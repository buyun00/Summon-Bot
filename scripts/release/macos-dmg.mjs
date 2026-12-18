import { spawnSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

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
  return { dir, key: join(dir, 'AuthKey.p8'), p12: join(dir, 'DeveloperID.p12'),
    keychain: join(dir, 'signing.keychain-db'), searchList: join(dir, 'search-list.json') };
}

function safeDiagnostic(stderr, privateValues) {
  let message = stripVTControlCharacters(stderr || '');
  for (const [key, value] of Object.entries(process.env)) {
    if (value && /^(?:APPLE_|SUMMON_(?:ASC|MACOS)_|GH_TOKEN$|GITHUB_TOKEN$)/.test(key)) {
      message = message.replaceAll(value, '[redacted]');
    }
  }
  for (const value of privateValues) {
    if (value) message = message.replaceAll(JSON.stringify(value), '[redacted]').replaceAll(value, '[redacted]');
  }
  return message
    .replace(/-----BEGIN [^-]+-----[\s\S]*?(?:-----END [^-]+-----|$)/g, '[PEM redacted]')
    .replace(/(?:authorization:|bearer\s|https?:\/\/)[^\r\n]*/gi, '[redacted]')
    .replace(/Developer ID Application: [^\r\n"]*?\([A-Z0-9]{10}\)/g, 'Developer ID Application [redacted]')
    .replace(/[A-Za-z0-9+/_=-]{40,}/g, '[redacted]')
    .replaceAll('::', ': :').replaceAll('##[', '# #[').trim();
}

// Keep the runner's macOS security session and Xcode settings. Never log argv,
// stdin or stdout (security can return key material and certificate details).
function run(tool, args, { input, privateValues = [], label = tool + ' ' + args[0], timeout = 120_000 } = {}) {
  const { HOME, TMPDIR, DEVELOPER_DIR, CODESIGN_ALLOCATE, SECURITYSESSIONID, USER, LOGNAME, LANG } = process.env;
  const result = spawnSync(tool, args, {
    input, encoding: 'utf8', timeout, killSignal: 'SIGKILL',
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME, TMPDIR, DEVELOPER_DIR, CODESIGN_ALLOCATE,
      SECURITYSESSIONID, USER, LOGNAME, LANG },
  });
  if (result.status !== 0) {
    const detail = safeDiagnostic(result.stderr, privateValues);
    throw new Error(label + ' failed (' + (result.error?.code || result.signal || result.status) + ')' +
      (detail ? '\n' + detail : ' — no stderr'));
  }
  return result.stdout.trim();
}

// Feed one command at a time to security's stdin so passwords stay out of argv.
function keychainCommand(...args) {
  const input = args.map(arg => JSON.stringify(arg)).join(' ') + '\n';
  if (Buffer.byteLength(input) >= 4096) throw new Error('security command exceeds its input buffer');
  const privateValues = args.filter((_, index) => ['-p', '-P', '-k'].includes(args[index - 1]));
  run('security', ['-i'], { input, label: 'security ' + args[0], privateValues });
}

function developerId(keychain) {
  const identities = (...paths) => {
    const listing = run('security', ['find-identity', '-v', '-p', 'codesigning', ...paths]);
    return [...listing.matchAll(/"(Developer ID Application: [^"\r\n]+)"/g)]
      .map(match => match[1]).filter(name => name.endsWith(' (' + team + ')'));
  };
  const scoped = identities(keychain);
  if (scoped.length !== 1) throw new Error('Expected one valid Summon Developer ID Application identity in the CI keychain');
  const [identity] = scoped;
  if (identities().filter(name => name === identity).length !== 1) {
    throw new Error('The imported Developer ID must resolve uniquely on the user keychain search list');
  }
  return identity;
}

function prepare() {
  const { dir, key, p12, keychain, searchList } = signingPaths();
  const { APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD, SUMMON_ASC_PRIVATE_KEY } = process.env;
  if (!APPLE_CERTIFICATE || !APPLE_CERTIFICATE_PASSWORD || !SUMMON_ASC_PRIVATE_KEY) {
    throw new Error('Missing macOS signing certificate, password or notarization key');
  }
  mkdirSync(dir, { mode: 0o700 });
  const options = { mode: 0o600, flag: 'wx' };
  try {
    writeFileSync(key, SUMMON_ASC_PRIVATE_KEY, options);
    const previous = run('security', ['list-keychains', '-d', 'user']).split(/\r?\n/)
      .map(line => line.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
    writeFileSync(searchList, JSON.stringify(previous), options);

    // One CI-owned keychain outlives Tauri's app and DMG bundlers. Leave the
    // default keychain alone and restore the search list on every exit path.
    const password = randomBytes(32).toString('hex');
    keychainCommand('create-keychain', '-p', password, keychain);
    run('security', ['set-keychain-settings', '-lut', '10800', keychain]);
    keychainCommand('unlock-keychain', '-p', password, keychain);
    writeFileSync(p12, Buffer.from(APPLE_CERTIFICATE, 'base64'), options);
    try {
      keychainCommand('import', p12, '-f', 'pkcs12', '-t', 'agg', '-P', APPLE_CERTIFICATE_PASSWORD, '-k', keychain, '-T', '/usr/bin/codesign');
    } finally {
      rmSync(p12, { force: true });
    }
    keychainCommand('set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', password, keychain);
    run('security', ['list-keychains', '-d', 'user', '-s', keychain, ...previous]);

    const pem = run('security', ['find-certificate', '-c', 'Developer ID Application:', '-p', keychain]);
    const cert = new X509Certificate(pem);
    const from = cert.validFromDate, until = cert.validToDate;
    console.log('Developer ID Application certificate validity (UTC) ' + from.toISOString() + ' to ' + until.toISOString());
    if (Date.now() < from.getTime() || Date.now() >= until.getTime()) throw new Error('Developer ID certificate outside validity period');
    const identity = developerId(keychain);
    console.log('::add-mask::' + identity.replaceAll('%', '%25'));
    appendFileSync(process.env.GITHUB_OUTPUT, 'key_path=' + key + '\nsigning_identity=' + identity + '\n');
  } catch (error) {
    cleanup();
    throw error;
  }
}

function removeIdentity() {
  const { keychain, p12, searchList } = signingPaths();
  try {
    if (existsSync(searchList)) {
      const previous = JSON.parse(readFileSync(searchList, 'utf8'));
      run('security', ['list-keychains', '-d', 'user', '-s', ...previous]);
      rmSync(searchList);
    }
  } finally {
    try {
      if (existsSync(keychain)) run('security', ['delete-keychain', keychain]);
    } finally {
      rmSync(p12, { force: true });
    }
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
  const { key, keychain } = signingPaths();
  const { APPLE_SIGNING_IDENTITY, APPLE_API_KEY, APPLE_API_ISSUER, APPLE_API_KEY_PATH } = process.env;
  const product = products[arch];
  try {
    if (!APPLE_API_KEY || !APPLE_API_ISSUER || APPLE_API_KEY_PATH !== key || !existsSync(key)) {
      throw new Error('Missing macOS notarization credentials');
    }
    if (!APPLE_SIGNING_IDENTITY || developerId(keychain) !== APPLE_SIGNING_IDENTITY) {
      throw new Error('The Developer ID used by Tauri is no longer available for the final DMG');
    }
    const file = lstatSync(dmg);
    if (!file.isFile() || !dmg.endsWith('.dmg') || !file.size) throw new Error('Missing final macOS disk image');
    // Both the signature and the stapled ticket modify the staged installer.
    if (!(file.mode & 0o200)) chmodSync(dmg, file.mode | 0o200);
    console.log('Signing final ' + basename(dmg) + ' with the Tauri Developer ID');
    run('codesign', ['--force', '--timestamp', '--sign', APPLE_SIGNING_IDENTITY, '--identifier', product.id + '.dmg', dmg],
      { label: 'codesign final ' + basename(dmg) });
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
  const identity = process.env.APPLE_SIGNING_IDENTITY;
  if (!identity) throw new Error('Missing the expected Developer ID for release verification');
  const requirement = '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
    ' and certificate leaf[subject.CN] = ' + JSON.stringify(identity) +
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
