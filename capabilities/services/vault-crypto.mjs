import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const VAULT_AAD = Buffer.from('summon-vault-v2', 'utf8');
const KEY_BYTES = 32;
const KEYCHAIN_SERVICE = 'org.lin0.summon.vault';

function scopeHash(dataRoot) {
  return createHash('sha256').update(resolve(dataRoot)).digest('hex').slice(0, 12);
}

function runCommand(file, args, stdinText = null, timeoutMs = 15_000) {
  return new Promise((resolveDone, rejectDone) => {
    const child = spawn(file, args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch {}
      rejectDone(new Error(`Key protector timed out (${file})`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectDone(err);
    });
    child.once('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolveDone({ stdout: stdout.trim(), stderr: stderr.trim() });
      else rejectDone(new Error(stderr.trim() || `Exited with code ${code}`));
    });
    child.stdin.on('error', () => {});
    if (stdinText !== null && stdinText !== undefined) child.stdin.write(stdinText);
    child.stdin.end();
  });
}

async function atomicWriteUtf8(filePath, content) {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${randomBytes(3).toString('hex')}`;
  await writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  try {
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

async function runWindowsDpapi(mode, inputBase64, entropyBase64) {
  const psExe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$raw = [Console]::In.ReadToEnd().Trim()',
    '$bytes = [Convert]::FromBase64String($raw)',
    `$entropy = [Convert]::FromBase64String("${entropyBase64}")`,
    mode === 'protect'
      ? '$out = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)'
      : '$out = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const { stdout } = await runCommand(psExe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], inputBase64);
  if (!stdout) throw new Error('DPAPI returned empty output');
  return stdout;
}

async function loadOrCreateWindowsDpapiKey(configDir, dataRoot, { allowCreate = true } = {}) {
  const dpapiFile = join(configDir, 'vault.key.dpapi');
  const entropy = createHash('sha256').update(`summon-vault-dpapi:${resolve(dataRoot)}`).digest().toString('base64');
  if (existsSync(dpapiFile)) {
    const blobBase64 = (await readFile(dpapiFile, 'utf8')).trim();
    const plainBase64 = await runWindowsDpapi('unprotect', blobBase64, entropy);
    const key = Buffer.from(plainBase64, 'base64');
    if (key.length !== KEY_BYTES) throw new Error('Invalid DPAPI unwrapped vault key length');
    return { key, protection: { backend: 'dpapi', label: 'Windows DPAPI 加密' } };
  }
  if (!allowCreate) {
    throw new Error('本机加密保险箱（vault.enc）已存在但缺少 Windows DPAPI 主密钥文件（vault.key.dpapi），已拒绝重建主密钥');
  }
  const key = randomBytes(KEY_BYTES);
  const blobBase64 = await runWindowsDpapi('protect', key.toString('base64'), entropy);
  await atomicWriteUtf8(dpapiFile, `${blobBase64}\n`);
  return { key, protection: { backend: 'dpapi', label: 'Windows DPAPI 加密' } };
}

async function loadOrCreateMacKeychainKey(dataRoot, { allowCreate = true } = {}) {
  const account = `master-key-${scopeHash(dataRoot)}`;
  let findError = null;
  try {
    const { stdout } = await runCommand('/usr/bin/security', [
      'find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account, '-w',
    ]);
    const key = Buffer.from(stdout.trim(), 'hex');
    if (key.length === KEY_BYTES) {
      return { key, protection: { backend: 'keychain', label: 'macOS 钥匙串加密' } };
    }
    findError = new Error('macOS Keychain returned an unexpected vault master key length');
  } catch (err) {
    findError = err;
  }
  if (!allowCreate) {
    throw new Error(
      `无法从 macOS 钥匙串读取本机凭据主密钥（vault.enc 已存在）；请解锁登录钥匙串后重试，系统已拒绝覆盖或重建主密钥（${findError?.message || 'keychain_error'}）`,
    );
  }
  const key = randomBytes(KEY_BYTES);
  const hex = key.toString('hex');
  // Use `-i` interactive stdin without `-U` so the hex key never appears in argv and never overwrites an existing entry.
  const cmd = `add-generic-password -s "${KEYCHAIN_SERVICE}" -a "${account}" -w "${hex}"\n`;
  await runCommand('/usr/bin/security', ['-i'], cmd);
  // Confirm read-back works without prompt before relying on Keychain
  const { stdout } = await runCommand('/usr/bin/security', [
    'find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account, '-w',
  ]);
  if (stdout.trim() !== hex) throw new Error('macOS Keychain verification mismatch');
  return { key, protection: { backend: 'keychain', label: 'macOS 钥匙串加密' } };
}

async function loadOrCreateFileKey(configDir, { allowCreate = true } = {}) {
  const keyFile = join(configDir, 'vault.key');
  if (existsSync(keyFile)) {
    const raw = (await readFile(keyFile, 'utf8')).trim();
    const key = Buffer.from(raw, 'hex');
    if (key.length !== KEY_BYTES) throw new Error('Invalid vault key file');
    return { key, protection: { backend: 'file_key', label: '本机密钥加密' } };
  }
  if (!allowCreate) {
    throw new Error('本机加密保险箱（vault.enc）已存在但缺少主密钥文件（vault.key），已拒绝重建主密钥');
  }
  const key = randomBytes(KEY_BYTES);
  await atomicWriteUtf8(keyFile, `${key.toString('hex')}\n`);
  return { key, protection: { backend: 'file_key', label: '本机密钥加密' } };
}

/**
 * Load or initialize the 32-byte AES-256-GCM master key for `config/vault.enc`.
 * Invoked once at Gateway startup; the unwrapped key stays strictly in memory.
 * When `config/vault.enc` already exists, never mint or overwrite a replacement master key.
 */
export async function loadOrCreateVaultMasterKey(dataRoot) {
  const configDir = join(resolve(dataRoot), 'config');
  await mkdir(configDir, { recursive: true });

  const vaultExists = existsSync(join(configDir, 'vault.enc'));
  const dpapiFile = join(configDir, 'vault.key.dpapi');
  const rawKeyFile = join(configDir, 'vault.key');

  if (process.platform === 'win32') {
    if (existsSync(rawKeyFile) && !existsSync(dpapiFile)) {
      return loadOrCreateFileKey(configDir, { allowCreate: !vaultExists });
    }
    try {
      return await loadOrCreateWindowsDpapiKey(configDir, dataRoot, { allowCreate: !vaultExists });
    } catch (error) {
      if (vaultExists || existsSync(dpapiFile)) {
        throw new Error(`无法使用 Windows DPAPI 解密本机凭据主密钥（vault.key.dpapi）；请确认使用原 Windows 用户运行 Summon Bot（${error?.message || 'dpapi_error'}）`);
      }
      return loadOrCreateFileKey(configDir, { allowCreate: true });
    }
  }

  if (process.platform === 'darwin') {
    if (existsSync(rawKeyFile)) {
      return loadOrCreateFileKey(configDir, { allowCreate: !vaultExists });
    }
    try {
      return await loadOrCreateMacKeychainKey(dataRoot, { allowCreate: !vaultExists });
    } catch (error) {
      if (vaultExists) throw error;
      return loadOrCreateFileKey(configDir, { allowCreate: true });
    }
  }

  return loadOrCreateFileKey(configDir, { allowCreate: !vaultExists });
}

export function encryptVaultDocument(masterKey, doc) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', masterKey, iv);
  cipher.setAAD(VAULT_AAD);
  const plaintext = Buffer.from(JSON.stringify(doc), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 2,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: encrypted.toString('base64'),
  };
}

export function decryptVaultDocument(masterKey, envelope) {
  if (!envelope || typeof envelope !== 'object' || envelope.v !== 2 || envelope.alg !== 'aes-256-gcm') {
    throw new Error('Unsupported encrypted vault envelope');
  }
  const iv = Buffer.from(String(envelope.iv || ''), 'base64');
  const tag = Buffer.from(String(envelope.tag || ''), 'base64');
  const ct = Buffer.from(String(envelope.ct || ''), 'base64');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Corrupted encrypted vault parameters');
  const decipher = createDecipheriv('aes-256-gcm', masterKey, iv);
  decipher.setAAD(VAULT_AAD);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

export async function writeEncryptedVaultAtomically(filePath, masterKey, doc) {
  const envelope = encryptVaultDocument(masterKey, doc);
  await atomicWriteUtf8(filePath, JSON.stringify(envelope, null, 2) + '\n');
}

export async function readEncryptedVault(filePath, masterKey) {
  const raw = await readFile(filePath, 'utf8');
  const envelope = JSON.parse(raw);
  return decryptVaultDocument(masterKey, envelope);
}
