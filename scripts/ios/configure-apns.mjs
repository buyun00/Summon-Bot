import { readFile, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { createPrivateKey, randomUUID } from 'node:crypto';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJson } from '../build/files.mjs';
import { loadLocalEnv } from '../installation/local-env.mjs';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
loadLocalEnv([join(sourceRoot, '.env')]);
const [keyFile, keyId] = process.argv.slice(2);
if (!keyFile || !/^[A-Z0-9]{10}$/.test(keyId || '')) throw new Error('Usage: node scripts/ios/configure-apns.mjs PRIVATE_P8_FILE KEY_ID');
if (process.platform !== 'win32') throw new Error('Run APNs configuration on the Windows production host');
const dataRoot = String(process.env.SUMMON_DATA_ROOT || '').trim();
if (!dataRoot) throw new Error('Set SUMMON_DATA_ROOT in .env or the environment before configuring APNs');
const teamId = String(process.env.SUMMON_APPLE_TEAM_ID || '').trim();
if (!/^[A-Z0-9]{10}$/.test(teamId)) throw new Error('Set SUMMON_APPLE_TEAM_ID (10-char Apple Team ID) in .env or the environment');
const raw = await readFile(resolve(keyFile));
const key = createPrivateKey(raw);
if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('Expected an APNs P-256 private key');
// This does not prove Apple granted APNs access; confirm the key in the Developer portal.
const root = join(resolve(dataRoot), 'config');
await mkdir(root, { recursive: true });
const keyStage = join(root, `.apns-${randomUUID()}.tmp`);
try {
  await writeFile(keyStage, raw, { mode: 0o600, flag: 'wx', flush: true });
  await rename(keyStage, join(root, 'apns.p8'));
  await writeJson(join(root, 'apns.json'), { teamId, keyId, bundleId: 'org.lin0.summon' });
} finally { await unlink(keyStage).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
console.log('APNs configuration saved in the production data root. Restart the existing gateway to activate it.');
