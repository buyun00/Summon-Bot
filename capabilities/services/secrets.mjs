import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createPathAccess, pathWithin, sensitivePath } from '../../bot/src/capabilities/file-policy.mjs';
import { protectedRuntimeDirs } from '../bot-management/folders.mjs';
import { reject, user } from '../platform/contract.mjs';
import { loadOrCreateVaultMasterKey, readEncryptedVault, writeEncryptedVaultAtomically } from './vault-crypto.mjs';

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VAULT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const VAULT_FIELD_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const VAULT_PLACEHOLDER_RE = /\{\{vault:([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?:\.([A-Za-z0-9][A-Za-z0-9_-]{0,63}))?\}\}/g;
const VAULT_REF_SINGLE_RE = /^(?:\{\{vault:)?([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?:\.([A-Za-z0-9][A-Za-z0-9_-]{0,63}))?(?:\}\})?$/;
const HOST_PATTERN_RE = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|localhost)$/;

const RESERVED_ENV_NAMES = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'COMSPEC', 'WINDIR', 'TEMP', 'TMP',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA', 'COMPUTERNAME', 'USERNAME',
  'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'LD_PRELOAD', 'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'SUMMON_DATA_ROOT', 'SUMMON_RELEASE_NODE', 'SUMMON_RELEASE_RUNNER',
  'CODEX_HOME', 'GROK_HOME', 'GROK_AUTH_PATH', 'CLAUDE_CONFIG_DIR',
]);

const MODEL_PRESETS = Object.freeze({
  'opencode-go': { name: 'OpenCode Go', provider: 'opencode-go', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/go/v1', model: 'deepseek-v4.1-flash' },
  opencode: { name: 'OpenCode Zen', provider: 'opencode', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/v1', model: 'deepseek-v4.1-flash' },
  deepseek: { name: 'DeepSeek', provider: 'deepseek', api: 'openai-completions', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openai: { name: 'OpenAI', provider: 'openai', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.4' },
  anthropic: { name: 'Anthropic', provider: 'anthropic', api: 'anthropic-messages', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' },
  openrouter: { name: 'OpenRouter', provider: 'openrouter', api: 'openai-completions', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-5.4' },
});

function validateEnvName(name) {
  if (typeof name !== 'string' || !ENV_NAME_RE.test(name) || name.length > 128) {
    reject('invalid_env_name', '环境变量名须以字母或下划线开头，仅含字母、数字和下划线');
  }
  if (RESERVED_ENV_NAMES.has(name.toUpperCase())) {
    reject('reserved_env_name', `系统保留变量 ${name} 不允许通过隐私输入修改`, 403);
  }
  return name;
}

function validateEnvValue(value) {
  if (typeof value !== 'string' || !value.length || value.length > 16384) {
    reject('invalid_secret_value', '凭据内容不能为空且不能超过 16384 个字符');
  }
  if (/[\0\r\n]/.test(value)) {
    reject('invalid_secret_value', '环境变量值不支持包含换行符或空字符');
  }
  return value;
}

function slugifyVaultToken(raw, fallback = 'item') {
  const ascii = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 48);
  if (ascii && /^[a-z0-9]/.test(ascii)) return ascii;
  return `${fallback}_${Date.now().toString(36).slice(-5)}`;
}

function formatEnvLine(name, value) {
  const needsQuote = /^\s|\s$/.test(value) || value.includes('#');
  if (!needsQuote) return `${name}=${value}`;
  if (!value.includes('"')) return `${name}="${value}"`;
  if (!value.includes("'")) return `${name}='${value}'`;
  return `${name}=${value}`;
}

function parseEnvEntries(content) {
  const lines = String(content || '').split(/\r?\n/);
  const keys = new Map();
  for (const line of lines) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    keys.set(match[1], value);
  }
  return { lines, keys };
}

async function writeProjectEnvFileAtomically(filePath, updates = new Map(), removals = new Set()) {
  await mkdir(dirname(filePath), { recursive: true });
  let existing = '';
  if (existsSync(filePath)) {
    existing = await readFile(filePath, 'utf8');
  }
  const rawLines = existing ? existing.split(/\r?\n/) : [];
  if (rawLines.length && rawLines.at(-1) === '') rawLines.pop();
  const seen = new Set();
  const nextLines = [];
  for (const line of rawLines) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) {
      nextLines.push(line);
      continue;
    }
    const key = match[1];
    if (removals.has(key)) continue;
    if (updates.has(key)) {
      if (!seen.has(key)) {
        nextLines.push(formatEnvLine(key, updates.get(key)));
        seen.add(key);
      }
      continue;
    }
    nextLines.push(line);
  }
  for (const [key, value] of updates.entries()) {
    if (!seen.has(key)) nextLines.push(formatEnvLine(key, value));
  }
  const output = nextLines.length ? `${nextLines.join('\n')}\n` : '';
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmpPath, output, { encoding: 'utf8', mode: 0o600 });
  await rename(tmpPath, filePath);
}

function normalizeHttpPolicy(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    reject('invalid_http_policy', 'http_policy 格式无效');
  }
  const out = {};
  if (raw.allowed_hosts !== undefined) {
    const rawList = Array.isArray(raw.allowed_hosts)
      ? raw.allowed_hosts
      : (typeof raw.allowed_hosts === 'string' ? raw.allowed_hosts.split(/[\s,;]+/) : null);
    if (!rawList) reject('invalid_http_policy', 'allowed_hosts 须为域名数组或逗号分隔域名');
    const hosts = [];
    for (const entry of rawList) {
      let host = String(entry || '').trim().toLowerCase();
      if (!host) continue;
      if (/^https?:\/\//i.test(host)) {
        try { host = new URL(host).hostname.toLowerCase(); } catch { reject('invalid_http_policy', `无效的域名白名单项：${entry}`); }
      }
      host = host.replace(/\/.*$/, '').replace(/:\d+$/, '');
      if (!HOST_PATTERN_RE.test(host)) {
        reject('invalid_http_policy', `无效的域名白名单项：${entry}`);
      }
      if (!hosts.includes(host)) hosts.push(host);
    }
    if (hosts.length > 32) reject('invalid_http_policy', 'allowed_hosts 最多 32 个域名');
    if (hosts.length) out.allowed_hosts = hosts;
  }
  if (typeof raw.base_url === 'string' && raw.base_url.trim()) {
    let parsed;
    try { parsed = new URL(raw.base_url.trim()); } catch { reject('invalid_http_policy', 'base_url 不是合法的 URL'); }
    const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname.toLowerCase());
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
      reject('invalid_http_policy', 'base_url 须使用 https://（或本机回环地址）');
    }
    out.base_url = raw.base_url.trim().replace(/\/+$/, '');
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Single Encrypted Host Vault & Secret Delivery Service (Pillar 1).
 *
 * - Single source of truth: `config/vault.enc` encrypted with AES-256-GCM under an OS-protected master key.
 * - Zero `process.env` pollution: user secrets are NEVER written into Gateway's process.env or plaintext runtime.env.
 * - Least-exposure user API: `GET /api/vault` returns masked metadata only; plaintext is fetched on-demand via `POST /api/vault/:id/reveal`.
 * - AI only sees catalog metadata & `{{vault:<id>.<key>}}` handles; consumption happens via structured `env` or the local HTTP Secret Broker.
 */
export class SecretService {
  constructor({ dataRoot, models, platform, emit = () => {} }) {
    this.dataRoot = resolve(dataRoot);
    this.vaultEncPath = join(this.dataRoot, 'config', 'vault.enc');
    this.legacyVaultJsonPath = join(this.dataRoot, 'config', 'vault.json');
    this.legacyRuntimeEnvPath = join(this.dataRoot, 'config', 'runtime.env');
    this.models = models;
    this.platform = platform;
    this.emit = emit;
    this.masterKey = null;
    this.protection = { backend: 'uninitialized', label: '本机加密存储' };
    this.registry = new Set();
    this.vaultItems = [];
    this.writeQueue = Promise.resolve();
  }

  attach({ platform, models } = {}) {
    if (platform) this.platform = platform;
    if (models) this.models = models;
  }

  remember(value) {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (trimmed.length >= 6) this.registry.add(trimmed);
    if (value.length >= 6) this.registry.add(value);
    const auth = trimmed.match(/^(?:Bearer|Basic|Token)\s+(.+)$/i);
    if (auth?.[1] && auth[1].length >= 6) this.registry.add(auth[1]);
  }

  secrets() {
    return this.registry;
  }

  registerAllVaultSecrets(items = this.vaultItems) {
    for (const item of items) {
      if (!item || typeof item !== 'object' || !Array.isArray(item.fields)) continue;
      for (const f of item.fields) {
        if (!f || typeof f !== 'object') continue;
        if (f.secret !== false && typeof f.value === 'string') this.remember(f.value);
      }
    }
  }

  async persistVaultUnlocked(items = this.vaultItems) {
    await writeEncryptedVaultAtomically(this.vaultEncPath, this.masterKey, {
      schemaVersion: 2,
      items,
    });
  }

  async hydrate() {
    const keyInfo = await loadOrCreateVaultMasterKey(this.dataRoot);
    this.masterKey = keyInfo.key;
    this.protection = keyInfo.protection;

    let items = [];
    let dirty = false;

    if (existsSync(this.vaultEncPath)) {
      const decrypted = await readEncryptedVault(this.vaultEncPath, this.masterKey);
      if (Array.isArray(decrypted?.items)) items = decrypted.items;
    }

    // One-time upgrade migration from legacy plaintext vault.json / runtime.env -> encrypted vault.enc.
    // Never delete a legacy file unless it read & parsed cleanly AND every migrated entry is verified in vault.enc.
    const hasLegacyJson = existsSync(this.legacyVaultJsonPath);
    const hasLegacyEnv = existsSync(this.legacyRuntimeEnvPath);
    if (hasLegacyJson || hasLegacyEnv) {
      const existingIds = new Set(items.map(i => i.id));
      const linkedEnvNames = new Set();
      for (const item of items) {
        for (const f of (item.fields || [])) {
          if (typeof f?.env_name === 'string' && f.env_name.trim()) linkedEnvNames.add(f.env_name.trim());
        }
      }

      let jsonMigratedOk = false;
      const expectedJsonIds = [];
      if (hasLegacyJson) {
        try {
          const parsed = JSON.parse(await readFile(this.legacyVaultJsonPath, 'utf8'));
          if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) {
            console.warn('[vault-migration] legacy vault.json has unexpected structure; preserving source file');
          } else {
            let allEntriesValid = true;
            for (const legacyItem of parsed.items) {
              if (!legacyItem || typeof legacyItem !== 'object' || typeof legacyItem.id !== 'string' || !legacyItem.id.trim()) {
                allEntriesValid = false;
                continue;
              }
              expectedJsonIds.push(legacyItem.id);
              if (!existingIds.has(legacyItem.id)) {
                items.push(legacyItem);
                existingIds.add(legacyItem.id);
                dirty = true;
                for (const f of (legacyItem.fields || [])) {
                  if (typeof f?.env_name === 'string' && f.env_name.trim()) linkedEnvNames.add(f.env_name.trim());
                }
              }
            }
            jsonMigratedOk = allEntriesValid;
            if (!allEntriesValid) {
              console.warn('[vault-migration] legacy vault.json contained invalid entries; preserving source file');
            }
          }
        } catch (err) {
          console.warn(`[vault-migration] failed reading legacy vault.json (${err?.message || 'parse_error'}); preserving source file`);
        }
      }

      let envMigratedOk = false;
      const expectedEnvNames = [];
      if (hasLegacyEnv) {
        try {
          const content = await readFile(this.legacyRuntimeEnvPath, 'utf8');
          const { keys } = parseEnvEntries(content);
          const nowIso = new Date().toISOString();
          for (const [envName, envVal] of keys.entries()) {
            if (!envVal) continue;
            expectedEnvNames.push(envName);
            if (linkedEnvNames.has(envName)) continue;
            let id = slugifyVaultToken(envName, 'env');
            while (existingIds.has(id)) id = `${id}_${Math.random().toString(36).slice(2, 5)}`;
            existingIds.add(id);
            linkedEnvNames.add(envName);
            items.push({
              id,
              name: envName,
              category: 'env',
              note: '已迁移至加密保险箱',
              fields: [{ key: 'value', label: envName, value: envVal, secret: true, env_name: envName }],
              created_at: nowIso,
              updated_at: nowIso,
            });
            dirty = true;
          }
          envMigratedOk = true;
        } catch (err) {
          console.warn(`[vault-migration] failed reading legacy runtime.env (${err?.message || 'read_error'}); preserving source file`);
        }
      }

      if (dirty || !existsSync(this.vaultEncPath)) {
        await this.persistVaultUnlocked(items);
      }
      this.vaultItems = items;

      // Verify encrypted vault decrypts cleanly and contains every expected item/env before unlinking each legacy file.
      const verified = await readEncryptedVault(this.vaultEncPath, this.masterKey);
      if (Array.isArray(verified?.items)) {
        const verifiedIds = new Set(verified.items.map(i => i?.id).filter(Boolean));
        const verifiedEnvs = new Set();
        for (const item of verified.items) {
          for (const f of (item?.fields || [])) {
            if (typeof f?.env_name === 'string' && f.env_name.trim()) verifiedEnvs.add(f.env_name.trim());
          }
        }
        if (hasLegacyJson && jsonMigratedOk && expectedJsonIds.every(id => verifiedIds.has(id))) {
          await unlink(this.legacyVaultJsonPath).catch(() => {});
        }
        if (hasLegacyEnv && envMigratedOk && expectedEnvNames.every(name => verifiedEnvs.has(name))) {
          await unlink(this.legacyRuntimeEnvPath).catch(() => {});
        }
      }
    } else {
      this.vaultItems = items;
    }

    this.registerAllVaultSecrets(this.vaultItems);
  }

  serialize(task) {
    const run = this.writeQueue.then(task, task);
    this.writeQueue = run.catch(() => {});
    return run;
  }

  /**
   * AI-safe Vault catalog: NEVER includes field values!
   * Returns only item metadata, optional http_policy, field names/labels, and `{{vault:<id>.<key>}}` handles.
   */
  listVaultCatalog() {
    return {
      items: this.vaultItems.map(item => ({
        kind: 'vault',
        id: item.id,
        name: item.name,
        category: item.category || 'general',
        ...(item.note ? { note: item.note } : {}),
        ...(item.http_policy ? { http_policy: item.http_policy } : {}),
        fields: (item.fields || []).map(f => ({
          key: f.key,
          label: f.label || f.key,
          secret: f.secret !== false,
          ...(f.env_name ? { env_name: f.env_name } : {}),
          placeholder: `{{vault:${item.id}.${f.key}}}`,
        })),
        updated_at: item.updated_at || item.created_at || null,
      })),
    };
  }

  /**
   * Least-exposure user Vault listing.
   * Secret fields are NEVER returned in plaintext here — only non-secret fields include `value`.
   * Clients call `POST /api/vault/:id/reveal` on demand when the user explicitly clicks eye/copy/edit.
   */
  listVaultForUser() {
    return {
      protection: this.protection,
      items: [...this.vaultItems]
        .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')))
        .map(item => ({
          id: item.id,
          name: item.name,
          category: item.category || 'general',
          note: item.note || '',
          ...(item.http_policy ? { http_policy: item.http_policy } : {}),
          fields: (item.fields || []).map(f => {
            const isSecret = f.secret !== false;
            return {
              key: f.key,
              label: f.label || f.key,
              value: isSecret ? null : (f.value ?? ''),
              secret: isSecret,
              has_value: Boolean(f.value),
              masked: isSecret,
              ...(f.env_name ? { env_name: f.env_name } : {}),
              placeholder: `{{vault:${item.id}.${f.key}}}`,
            };
          }),
          created_at: item.created_at || null,
          updated_at: item.updated_at || null,
        })),
    };
  }

  /**
   * User-only on-demand secret reveal for a single item or single field.
   * Never expose to Bot tools!
   */
  revealVaultSecret(rawId, rawKey = null) {
    const id = String(rawId || '').trim();
    const item = this.vaultItems.find(entry => entry.id === id);
    if (!item) reject('vault_item_not_found', `未找到保险箱条目：${id}`, 404);
    const fields = Array.isArray(item.fields) ? item.fields : [];
    if (rawKey !== null && rawKey !== undefined && String(rawKey).trim()) {
      const key = String(rawKey).trim();
      const field = fields.find(f => f.key === key);
      if (!field) reject('vault_field_not_found', `未找到字段：${id}.${key}`, 404);
      return { ok: true, id: item.id, key: field.key, value: field.value ?? '' };
    }
    return {
      ok: true,
      id: item.id,
      values: Object.fromEntries(fields.map(f => [f.key, f.value ?? ''])),
    };
  }

  /**
   * Resolve a Vault reference (`{{vault:id.key}}`, `id.key`, `id`, or `{ vault: "..." }`).
   * Returns `{ item, field, value, secret, placeholder, httpPolicy }`.
   */
  resolveRef(rawRef) {
    const text = typeof rawRef === 'string'
      ? rawRef.trim()
      : (rawRef && typeof rawRef === 'object' && typeof rawRef.vault === 'string' ? rawRef.vault.trim() : '');
    const match = text.match(VAULT_REF_SINGLE_RE);
    if (!match) {
      reject('invalid_vault_ref', `无效的保险箱引用格式："${text}"（应为 {{vault:<id>.<key>}} 或 <id>.<key>）`);
    }
    const [, itemId, fieldKey] = match;
    const item = this.vaultItems.find(entry => entry.id === itemId);
    if (!item) {
      const available = this.vaultItems.slice(0, 12).map(i => i.id).join(', ');
      reject('vault_ref_not_found', `保险箱中未找到条目 "${itemId}"${available ? `（可用条目：${available}）` : '（当前保险箱为空）'}`, 404);
    }
    const fields = Array.isArray(item.fields) ? item.fields : [];
    let field = null;
    if (fieldKey) {
      field = fields.find(f => f.key === fieldKey || f.env_name === fieldKey);
    } else if (fields.length === 1) {
      field = fields[0];
    } else {
      field = fields.find(f => ['value', 'api_key', 'token', 'password', 'secret'].includes(f.key));
    }
    if (!field) {
      const availFields = fields.map(f => `${item.id}.${f.key}`).join(', ');
      reject('vault_field_not_found', `保险箱条目 "${itemId}" 中未找到字段 "${fieldKey || '(default)'}"（可用字段：${availFields}）`, 404);
    }
    const value = String(field.value ?? '');
    const secret = field.secret !== false;
    const placeholder = `{{vault:${item.id}.${field.key}}}`;
    if (secret && value.length >= 6) this.remember(value);
    return {
      item,
      field,
      value,
      secret,
      placeholder,
      httpPolicy: item.http_policy || null,
    };
  }

  /**
   * Look up a credential bound to an env_name directly from the encrypted Vault (never from Gateway process.env).
   */
  resolveEnvValue(rawName) {
    const name = String(rawName || '').trim();
    if (!name || !ENV_NAME_RE.test(name)) return null;
    for (const item of this.vaultItems) {
      for (const field of (item.fields || [])) {
        if (field?.env_name === name) {
          const value = String(field.value ?? '');
          const secret = field.secret !== false;
          const placeholder = `{{vault:${item.id}.${field.key}}}`;
          if (secret && value.length >= 6) this.remember(value);
          return { item, field, value, secret, placeholder, httpPolicy: item.http_policy || null };
        }
      }
    }
    return null;
  }

  /**
   * Resolve `{{vault:<id>.<key>}}` (or single-field `{{vault:<id>}}`) placeholders right before execution.
   * Returns `{ text, secrets, placeholderMap }` so outputs are automatically reverse-masked before returning to LLMs.
   */
  resolvePlaceholders(rawText) {
    if (typeof rawText !== 'string' || !rawText.includes('{{vault:')) {
      return { text: rawText, secrets: [], placeholderMap: new Map() };
    }
    const secrets = [];
    const placeholderMap = new Map();
    const resolved = rawText.replace(VAULT_PLACEHOLDER_RE, (full, itemId, fieldKey) => {
      const res = this.resolveRef(fieldKey ? `${itemId}.${fieldKey}` : itemId);
      const val = res.value;
      if (val.length >= 4 && res.secret) {
        secrets.push(val);
        placeholderMap.set(val, res.placeholder);
        this.remember(val);
      } else if (val.length >= 6) {
        placeholderMap.set(val, res.placeholder);
      }
      return val;
    });
    return { text: resolved, secrets, placeholderMap };
  }

  normalizeVaultFields(rawFields, existingItem = null) {
    if (!Array.isArray(rawFields) || !rawFields.length || rawFields.length > 30) {
      reject('invalid_vault_fields', '保险箱条目须包含 1 至 30 个字段');
    }
    const existingByKey = new Map(
      Array.isArray(existingItem?.fields) ? existingItem.fields.map(f => [f.key, f]) : [],
    );
    const seenKeys = new Set();
    const out = [];
    for (let i = 0; i < rawFields.length; i++) {
      const f = rawFields[i];
      if (!f || typeof f !== 'object') reject('invalid_vault_fields', '字段格式无效');
      const rawKey = String(f.key || f.env_name || f.label || `field_${i + 1}`).trim();
      let key = VAULT_FIELD_KEY_RE.test(rawKey) ? rawKey : slugifyVaultToken(rawKey, `f${i + 1}`);
      while (seenKeys.has(key)) key = `${key}_${i + 1}`;
      seenKeys.add(key);
      const label = String(f.label || key).trim().slice(0, 80) || key;
      const origKey = typeof f.original_key === 'string' && f.original_key.trim() ? f.original_key.trim() : '';
      const existingField = origKey ? existingByKey.get(origKey) : existingByKey.get(key);
      const keepExisting = f.keep_existing === true || ((f.value === undefined || f.value === null) && Boolean(existingField));
      const value = keepExisting
        ? String(existingField?.value ?? '')
        : (typeof f.value === 'string' ? f.value : String(f.value ?? ''));
      if (!value.length || value.length > 16384) {
        reject('invalid_secret_value', `字段「${label}」的内容不能为空且不能超过 16384 字符`);
      }
      const secret = f.secret !== false;
      let env_name;
      if (typeof f.env_name === 'string' && f.env_name.trim()) {
        env_name = validateEnvName(f.env_name.trim());
        validateEnvValue(value);
      }
      out.push({ key, label, value, secret, ...(env_name ? { env_name } : {}) });
    }
    return out;
  }

  async saveVaultItem(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      reject('invalid_vault_item', '保险箱条目格式无效');
    }
    const name = String(payload.name || payload.id || '').trim().slice(0, 80);
    if (!name) reject('invalid_vault_item', '请填写条目名称');
    const rawId = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : '';
    const existingById = rawId ? this.vaultItems.find(item => item.id === rawId) : null;
    let id = rawId;
    if (id && !VAULT_ID_RE.test(id)) {
      id = slugifyVaultToken(id, 'vault');
    }
    if (!id) {
      const base = slugifyVaultToken(name, 'vault');
      const existingIds = new Set(this.vaultItems.map(i => i.id));
      id = base;
      let n = 2;
      while (existingIds.has(id)) { id = `${base}_${n++}`; }
    }
    const category = String(payload.category || existingById?.category || 'general').trim().slice(0, 32) || 'general';
    const note = String(payload.note ?? existingById?.note ?? '').trim().slice(0, 240);
    const http_policy = payload.http_policy !== undefined
      ? normalizeHttpPolicy(payload.http_policy)
      : existingById?.http_policy;
    const fields = this.normalizeVaultFields(payload.fields, existingById);
    const nowIso = new Date().toISOString();

    const nextItem = {
      id,
      name,
      category,
      note,
      ...(http_policy ? { http_policy } : {}),
      fields,
      created_at: existingById?.created_at || nowIso,
      updated_at: nowIso,
    };

    await this.serialize(async () => {
      const nextList = existingById
        ? this.vaultItems.map(item => (item.id === existingById.id ? nextItem : item))
        : [nextItem, ...this.vaultItems.filter(item => item.id !== id)];
      await this.persistVaultUnlocked(nextList);
      this.vaultItems = nextList;
      for (const f of fields) {
        if (f.secret !== false) this.remember(f.value);
      }
    });

    try { this.platform?.rebuildKnowledgeIndex?.(); } catch {}
    this.emit('vault', { id: nextItem.id, action: existingById ? 'updated' : 'created' });

    return {
      ok: true,
      protection: this.protection,
      item: {
        id: nextItem.id,
        name: nextItem.name,
        category: nextItem.category,
        note: nextItem.note,
        ...(nextItem.http_policy ? { http_policy: nextItem.http_policy } : {}),
        fields: nextItem.fields.map(f => ({
          key: f.key,
          label: f.label,
          value: f.secret !== false ? null : f.value,
          secret: f.secret !== false,
          has_value: true,
          masked: f.secret !== false,
          ...(f.env_name ? { env_name: f.env_name } : {}),
          placeholder: `{{vault:${nextItem.id}.${f.key}}}`,
        })),
        created_at: nextItem.created_at,
        updated_at: nextItem.updated_at,
      },
      placeholders: nextItem.fields.map(f => `{{vault:${nextItem.id}.${f.key}}}`),
    };
  }

  async deleteVaultItem(rawId) {
    const id = String(rawId || '').trim();
    const existing = this.vaultItems.find(item => item.id === id);
    if (!existing) reject('vault_item_not_found', `未找到保险箱条目：${id}`, 404);
    const remaining = this.vaultItems.filter(item => item.id !== id);
    await this.serialize(async () => {
      await this.persistVaultUnlocked(remaining);
      this.vaultItems = remaining;
    });
    try { this.platform?.rebuildKnowledgeIndex?.(); } catch {}
    this.emit('vault', { id, action: 'deleted' });
    return { ok: true, deleted: id };
  }

  async listEnvKeys() {
    const seen = new Map();
    for (const item of this.vaultItems) {
      for (const f of (item.fields || [])) {
        if (typeof f?.env_name === 'string' && f.env_name.trim() && !seen.has(f.env_name.trim())) {
          const name = f.env_name.trim();
          seen.set(name, {
            name,
            active: true,
            source: 'vault',
            vault_id: item.id,
            placeholder: `{{vault:${item.id}.${f.key}}}`,
          });
        }
      }
    }
    return {
      keys: [...seen.values()].sort((a, b) => a.name.localeCompare(b.name)),
      path: 'vault.enc',
    };
  }

  async setEnvSecrets(entries, { vaultId = '', vaultName = '', vaultCategory = 'env', vaultNote = '' } = {}) {
    if (!Array.isArray(entries) || !entries.length || entries.length > 20) {
      reject('invalid_secret_entries', '请提供 1 至 20 项有效的环境变量凭据');
    }
    const updates = new Map();
    for (const item of entries) {
      if (!item || typeof item !== 'object') reject('invalid_secret_entries', '凭据条目格式无效');
      const name = validateEnvName(String(item.name || '').trim());
      const value = validateEnvValue(String(item.value ?? ''));
      updates.set(name, value);
    }
    const fields = [...updates.entries()].map(([name, value]) => ({
      key: slugifyVaultToken(name, 'key'),
      label: name,
      value,
      secret: true,
      env_name: name,
    }));
    const targetName = vaultName || (fields.length === 1 ? fields[0].label : `环境变量 (${fields.map(f => f.label).slice(0, 2).join(', ')})`);
    const existingByEnv = !vaultId && fields.length === 1
      ? this.vaultItems.find(item => (item.fields || []).length === 1 && item.fields[0].env_name === fields[0].env_name)
      : null;
    const savedVault = await this.saveVaultItem({
      id: vaultId || existingByEnv?.id || undefined,
      name: targetName,
      category: vaultCategory || 'env',
      note: vaultNote || '',
      fields,
    });
    const vaultReceipt = { id: savedVault.item.id, name: savedVault.item.name, placeholders: savedVault.placeholders };
    const configuredKeys = [...updates.keys()];
    return {
      ok: true,
      target_kind: 'env',
      target_label: `凭据保险箱（${this.protection.label}）`,
      configured_keys: configuredKeys,
      vault_item: vaultReceipt,
      detail: `已加密存入保险箱「${vaultReceipt.name}」（变量：${configuredKeys.join('、')}，替代符：${vaultReceipt.placeholders.join('、')}）`,
    };
  }

  async deleteEnvSecret(rawName) {
    const name = validateEnvName(String(rawName || '').trim());
    let removed = false;
    await this.serialize(async () => {
      const next = [];
      for (const item of this.vaultItems) {
        const fields = (item.fields || []).filter(f => f.env_name !== name);
        if (fields.length !== (item.fields || []).length) {
          removed = true;
          if (fields.length) next.push({ ...item, fields, updated_at: new Date().toISOString() });
        } else {
          next.push(item);
        }
      }
      if (removed) {
        await this.persistVaultUnlocked(next);
        this.vaultItems = next;
      }
    });
    if (removed) {
      try { this.platform?.rebuildKnowledgeIndex?.(); } catch {}
      this.emit('vault', { action: 'deleted_env', name });
    }
    return { ok: true, deleted: name };
  }

  async deliverFileEnv(target, entries) {
    const workspaceArg = typeof target?.workspace === 'string' && target.workspace.trim()
      ? target.workspace.trim()
      : null;
    if (!workspaceArg) reject('invalid_workspace', '请指定目标工作区');
    const relPath = typeof target?.path === 'string' && target.path.trim() ? target.path.trim() : '.env';
    if (isAbsolute(relPath) || relPath.includes('\0') || relPath.split(/[\\/]+/).some(part => !part || part === '.' || part === '..')) {
      reject('invalid_path', '目标环境文件路径必须是工作区内的安全相对路径');
    }
    const workspaceRoot = this.resolveWorkspaceRoot(workspaceArg);
    if (pathWithin(this.dataRoot, workspaceRoot) && relative(join(this.dataRoot, 'workspace'), workspaceRoot).startsWith('..')) {
      reject('protected_path', '不允许直接写入系统内部目录', 403);
    }
    const checkedPath = createPathAccess({
      workspace: workspaceRoot,
      protectedDirectories: protectedRuntimeDirs(this.dataRoot, this.platform.releaseRoot),
      protectedPath: sensitivePath,
    });
    const fullPath = await checkedPath(relPath, { operations: ['write'], file: false, exists: false });
    if (!Array.isArray(entries) || !entries.length || entries.length > 20) {
      reject('invalid_secret_entries', '请提供 1 至 20 项有效的环境变量凭据');
    }
    const updates = new Map();
    for (const item of entries) {
      const name = validateEnvName(String(item?.name || '').trim());
      const value = validateEnvValue(String(item?.value ?? ''));
      updates.set(name, value);
    }
    await this.serialize(async () => {
      await writeProjectEnvFileAtomically(fullPath, updates, new Set());
      for (const value of updates.values()) this.remember(value);
    });
    const configuredKeys = [...updates.keys()];
    return {
      ok: true,
      target_kind: 'file_env',
      target_label: target.label || `${relPath}`,
      path: relPath,
      configured_keys: configuredKeys,
      detail: `已安全写入 ${relPath}（${configuredKeys.join('、')}）`,
    };
  }

  resolveWorkspaceRoot(workspaceArg) {
    const record = this.platform.workspaceRecords().find(item => item.id === workspaceArg);
    if (record) {
      if (record.write === false) reject('workspace_readonly', '目标工作区为只读，无法写入环境文件', 403);
      return this.platform.authorizedDirectory(record.path);
    }
    return this.platform.authorizedDirectory(workspaceArg);
  }

  async deliverModelApiKey(target, fields) {
    const apiKey = String(fields.api_key ?? fields.apiKey ?? fields.key ?? '').trim();
    if (!apiKey) reject('invalid_secret_value', '请输入有效的 API Key');
    this.remember(apiKey);
    const catalog = this.models.catalog();
    const existingId = target.connection_id || fields.connection_id || null;
    const existing = existingId ? catalog.connections.find(item => item.id === existingId) : null;
    const presetKey = String(target.provider || fields.provider || '').trim().toLowerCase();
    const preset = MODEL_PRESETS[presetKey] || null;
    const savePayload = {
      kind: 'api',
      ...(existing ? { id: existing.id } : existingId ? { id: existingId } : {}),
      name: String(fields.name || target.name || existing?.name || preset?.name || '自定义 API').trim(),
      provider: String(fields.provider || target.provider || existing?.provider || preset?.provider || 'openai-compatible').trim(),
      api: String(fields.api || existing?.api || preset?.api || 'openai-completions').trim(),
      baseUrl: String(fields.base_url || fields.baseUrl || target.base_url || existing?.baseUrl || preset?.baseUrl || '').trim(),
      model: String(fields.model || target.model || existing?.model || preset?.model || '').trim(),
      apiKey,
      allowNoKey: false,
      activate: target.activate === true || fields.activate === true || !catalog.activeId,
    };
    const result = await this.models.save(savePayload);
    if (savePayload.activate) this.platform.initializeDefaults();
    this.platform.runtime?.resumeRecoveredRuns?.({ kind: 'model', id: result?.savedId || savePayload.id || null });
    this.emit('models.changed', { id: result?.savedId || savePayload.id || null });
    return {
      ok: true,
      target_kind: 'model_api_key',
      target_label: target.label || `模型连接 · ${savePayload.name}`,
      connection_id: result?.savedId || savePayload.id || null,
      configured_keys: ['API Key'],
      detail: `已安全保存「${savePayload.name}」的模型凭据`,
    };
  }

  async deliverSessionInput(target, fields, clientId) {
    const sessionId = String(target?.session_id || '').trim();
    if (!sessionId) reject('invalid_session', '缺少目标执行会话 ID');
    const session = this.platform?.store?.get?.('platform-sessions', sessionId);
    if (session && (session.engine === 'work_engine' || session.work_engine)) {
      reject('session_input_forbidden', '禁止直接向外部模型工作引擎会话注入明文凭据；请改用 api_grants 或结构化 env 授权', 400);
    }
    const rawValues = Object.values(fields || {}).filter(v => typeof v === 'string' && v.length > 0);
    const secretText = typeof fields?.input === 'string' ? fields.input : rawValues.join('\n');
    if (!secretText) reject('invalid_secret_value', '请输入要发送给执行会话的凭据');
    this.remember(secretText);
    const args = {
      target: { kind: 'session', id: sessionId },
      kind: 'reply',
      input: secretText,
      ...(target.request_id ? { request_id: target.request_id } : {}),
      ...(Number.isSafeInteger(target.control_version) ? { control_version: target.control_version } : {}),
    };
    await this.platform.executeTool('send_input', args, { actor: user, clientId });
    return {
      ok: true,
      target_kind: 'session_input',
      target_label: target.label || `执行会话 ${sessionId}`,
      configured_keys: ['会话凭据'],
      detail: '已直接送达目标执行会话，未进入聊天记录',
    };
  }

  buildVaultFieldsFromDeliver(payload, target, fields, entries) {
    const metaByKey = new Map();
    if (Array.isArray(payload.field_meta)) {
      for (const m of payload.field_meta) {
        if (m && typeof m === 'object' && m.key) metaByKey.set(m.key, m);
      }
    }
    const out = [];
    if (Array.isArray(entries) && entries.length) {
      for (const entry of entries) {
        if (!entry?.name || entry.value == null || entry.value === '') continue;
        const meta = metaByKey.get(entry.name);
        out.push({
          key: slugifyVaultToken(entry.name, 'field'),
          label: meta?.label || entry.name,
          value: String(entry.value),
          secret: meta ? meta.secret !== false : true,
          ...(ENV_NAME_RE.test(entry.name) && !RESERVED_ENV_NAMES.has(entry.name.toUpperCase()) ? { env_name: entry.name } : {}),
        });
      }
    }
    for (const [k, v] of Object.entries(fields || {})) {
      if (v == null || v === '') continue;
      if (out.some(f => f.env_name === k || f.key === slugifyVaultToken(k, 'field'))) continue;
      const meta = metaByKey.get(k);
      const envName = meta?.env_name && ENV_NAME_RE.test(meta.env_name) ? meta.env_name : undefined;
      out.push({
        key: slugifyVaultToken(k, 'field'),
        label: meta?.label || k,
        value: String(v),
        secret: meta ? meta.secret !== false : true,
        ...(envName ? { env_name: envName } : {}),
      });
    }
    return out;
  }

  async deliver(payload, clientId) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      reject('invalid_arguments', '隐私输入提交格式无效');
    }
    const target = payload.target && typeof payload.target === 'object' ? payload.target : { kind: 'vault' };
    const kind = target.kind || 'vault';
    const fields = payload.fields && typeof payload.fields === 'object' && !Array.isArray(payload.fields) ? payload.fields : {};
    const saveToVault = payload.save_to_vault !== false;
    const vaultId = String(payload.vault_id || target.vault_id || '').trim();
    const vaultName = String(payload.vault_name || target.vault_name || target.label || '').trim();
    const vaultCategory = String(payload.vault_category || target.vault_category || '').trim();
    const vaultNote = String(payload.vault_note || target.vault_note || '').trim();
    const httpPolicy = payload.http_policy !== undefined ? payload.http_policy : target.http_policy;

    if (kind === 'vault') {
      const vaultFields = Array.isArray(payload.vault_fields) && payload.vault_fields.length
        ? payload.vault_fields
        : this.buildVaultFieldsFromDeliver(payload, target, fields, payload.entries);
      if (!vaultFields.length) reject('invalid_secret_entries', '请至少填写一项凭据');
      const saved = await this.saveVaultItem({
        id: vaultId || undefined,
        name: vaultName || vaultFields[0].label,
        category: vaultCategory || 'general',
        note: vaultNote,
        ...(httpPolicy !== undefined ? { http_policy: httpPolicy } : {}),
        fields: vaultFields,
      });
      return {
        ok: true,
        target_kind: 'vault',
        target_label: `凭据保险箱 · ${saved.item.name}`,
        configured_keys: saved.item.fields.map(f => f.label),
        vault_item: { id: saved.item.id, name: saved.item.name, placeholders: saved.placeholders },
        detail: `已加密存入保险箱「${saved.item.name}」（替代符：${saved.placeholders.join('、')}）`,
      };
    }

    if (kind === 'env') {
      const entries = Array.isArray(payload.entries)
        ? payload.entries
        : Object.entries(fields).map(([name, value]) => ({ name, value }));
      return this.setEnvSecrets(entries, { vaultId, vaultName, vaultCategory: vaultCategory || 'env', vaultNote });
    }

    let result;
    if (kind === 'file_env') {
      const entries = Array.isArray(payload.entries)
        ? payload.entries
        : Object.entries(fields).map(([name, value]) => ({ name, value }));
      result = await this.deliverFileEnv(target, entries);
    } else if (kind === 'model_api_key') {
      result = await this.deliverModelApiKey(target, fields);
    } else if (kind === 'session_input') {
      result = await this.deliverSessionInput(target, fields, clientId);
    } else {
      reject('unsupported_secret_target', `不支持的隐私投递目标：${kind}`);
    }

    if (saveToVault && kind !== 'model_api_key') {
      try {
        const vaultFields = this.buildVaultFieldsFromDeliver(payload, target, fields, payload.entries);
        if (vaultFields.length) {
          const saved = await this.saveVaultItem({
            id: vaultId || undefined,
            name: vaultName || result.target_label || vaultFields[0].label,
            category: vaultCategory || (kind === 'file_env' ? 'env' : 'account'),
            note: vaultNote,
            ...(httpPolicy !== undefined ? { http_policy: httpPolicy } : {}),
            fields: vaultFields,
          });
          result.vault_item = { id: saved.item.id, name: saved.item.name, placeholders: saved.placeholders };
          result.detail = `${result.detail}；已同步加密存入保险箱「${saved.item.name}」（替代符：${saved.placeholders.join('、')}）`;
        }
      } catch {}
    }
    return result;
  }
}
