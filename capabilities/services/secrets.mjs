import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createPathAccess, pathWithin, sensitivePath } from '../../bot/src/capabilities/file-policy.mjs';
import { protectedRuntimeDirs } from '../bot-management/folders.mjs';
import { reject, user } from '../platform/contract.mjs';

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VAULT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const VAULT_FIELD_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const VAULT_PLACEHOLDER_RE = /\{\{vault:([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?:\.([A-Za-z0-9][A-Za-z0-9_-]{0,63}))?\}\}/g;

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

async function writeEnvFileAtomically(filePath, updates = new Map(), removals = new Set()) {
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

async function writeJsonFileAtomically(filePath, data) {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmpPath, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await rename(tmpPath, filePath);
}

/**
 * Direct host-side Vault & secret delivery service.
 * Secret values live in protected config/vault.json (+ synced runtime.env) and enter only via
 * user-authenticated HTTP routes. Bots only see catalog metadata & `{{vault:<id>.<key>}}`
 * placeholders; ExecRunner resolves placeholders right before process spawn and reverse-masks
 * any echoed values in outputs.
 */
export class SecretService {
  constructor({ dataRoot, models, platform, emit = () => {} }) {
    this.dataRoot = resolve(dataRoot);
    this.runtimeEnvPath = join(this.dataRoot, 'config', 'runtime.env');
    this.vaultPath = join(this.dataRoot, 'config', 'vault.json');
    this.models = models;
    this.platform = platform;
    this.emit = emit;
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

  async hydrate() {
    const envKeys = new Map();
    if (existsSync(this.runtimeEnvPath)) {
      try {
        const content = await readFile(this.runtimeEnvPath, 'utf8');
        const parsed = parseEnvEntries(content);
        for (const [name, value] of parsed.keys.entries()) {
          envKeys.set(name, value);
          if (process.env[name] === undefined) process.env[name] = value;
          this.remember(value);
        }
      } catch {}
    }

    let items = [];
    let dirty = false;
    if (existsSync(this.vaultPath)) {
      try {
        const parsed = JSON.parse(await readFile(this.vaultPath, 'utf8'));
        if (Array.isArray(parsed?.items)) items = parsed.items;
      } catch {}
    }

    // Register every secret field from vault.json into redactor registry & hydrate env_name values
    const linkedEnvNames = new Set();
    for (const item of items) {
      if (!item || typeof item !== 'object' || !Array.isArray(item.fields)) continue;
      for (const f of item.fields) {
        if (!f || typeof f !== 'object') continue;
        if (f.secret !== false && typeof f.value === 'string') this.remember(f.value);
        if (typeof f.env_name === 'string' && f.env_name.trim()) {
          linkedEnvNames.add(f.env_name.trim());
          if (process.env[f.env_name.trim()] === undefined && typeof f.value === 'string' && !/[\0\r\n]/.test(f.value)) {
            process.env[f.env_name.trim()] = f.value;
          }
        }
      }
    }

    // One-shot import any unlinked runtime.env keys into structured vault items
    const existingIds = new Set(items.map(i => i.id));
    const nowIso = new Date().toISOString();
    for (const [envName, envVal] of envKeys.entries()) {
      if (linkedEnvNames.has(envName)) continue;
      let id = slugifyVaultToken(envName, 'env');
      while (existingIds.has(id)) id = `${id}_${Math.random().toString(36).slice(2, 5)}`;
      existingIds.add(id);
      items.push({
        id,
        name: envName,
        category: 'env',
        note: '自动从 runtime.env 导入',
        fields: [{ key: 'value', label: envName, value: envVal, secret: true, env_name: envName }],
        created_at: nowIso,
        updated_at: nowIso,
      });
      dirty = true;
    }

    this.vaultItems = items;
    if (dirty) {
      try {
        await writeJsonFileAtomically(this.vaultPath, { schemaVersion: 1, items: this.vaultItems });
      } catch {}
    }
  }

  serialize(task) {
    const run = this.writeQueue.then(task, task);
    this.writeQueue = run.catch(() => {});
    return run;
  }

  /**
   * AI-safe Vault catalog: NEVER includes field values!
   * Returns only item metadata, field names/labels, and `{{vault:<id>.<key>}}` placeholders.
   */
  listVaultCatalog() {
    return {
      items: this.vaultItems.map(item => ({
        kind: 'vault',
        id: item.id,
        name: item.name,
        category: item.category || 'general',
        ...(item.note ? { note: item.note } : {}),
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
   * User-only Vault listing (exposes plaintext values for the authenticated host/client user).
   * Never invoke from Bot tools!
   */
  listVaultForUser() {
    return {
      items: [...this.vaultItems]
        .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')))
        .map(item => ({
          id: item.id,
          name: item.name,
          category: item.category || 'general',
          note: item.note || '',
          fields: (item.fields || []).map(f => ({
            key: f.key,
            label: f.label || f.key,
            value: f.value ?? '',
            secret: f.secret !== false,
            ...(f.env_name ? { env_name: f.env_name } : {}),
            placeholder: `{{vault:${item.id}.${f.key}}}`,
          })),
          created_at: item.created_at || null,
          updated_at: item.updated_at || null,
        })),
    };
  }

  /**
   * Resolve `{{vault:<id>.<key>}}` (or single-field `{{vault:<id>}}`) placeholders right before execution.
   * Returns { text, secrets, placeholderMap } where placeholderMap maps real values -> `{{vault:...}}`
   * so outputs are automatically reverse-masked before returning to LLMs.
   */
  resolvePlaceholders(rawText) {
    if (typeof rawText !== 'string' || !rawText.includes('{{vault:')) {
      return { text: rawText, secrets: [], placeholderMap: new Map() };
    }
    const secrets = [];
    const placeholderMap = new Map();
    const byId = new Map(this.vaultItems.map(item => [item.id, item]));
    const resolved = rawText.replace(VAULT_PLACEHOLDER_RE, (full, itemId, fieldKey) => {
      const item = byId.get(itemId);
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
        field = fields.find(f => f.key === 'value' || f.key === 'token' || f.key === 'password');
      }
      if (!field) {
        const availFields = fields.map(f => `${item.id}.${f.key}`).join(', ');
        reject('vault_field_not_found', `保险箱条目 "${itemId}" 中未找到字段 "${fieldKey || '(default)'}"（可用字段：${availFields}）`, 404);
      }
      const val = String(field.value ?? '');
      const canonicalPlaceholder = `{{vault:${item.id}.${field.key}}}`;
      // Protect all substituted values >= 4 chars (and always remember secret fields globally)
      if (val.length >= 4 && field.secret !== false) {
        secrets.push(val);
        placeholderMap.set(val, canonicalPlaceholder);
        this.remember(val);
      } else if (val.length >= 6) {
        // Also reverse-mask non-secret vault values (URLs, paths, hosts) so real values never leak back into LLM context
        placeholderMap.set(val, canonicalPlaceholder);
      }
      return val;
    });
    return { text: resolved, secrets, placeholderMap };
  }

  normalizeVaultFields(rawFields) {
    if (!Array.isArray(rawFields) || !rawFields.length || rawFields.length > 30) {
      reject('invalid_vault_fields', '保险箱条目须包含 1 至 30 个字段');
    }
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
      const value = typeof f.value === 'string' ? f.value : String(f.value ?? '');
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
    const fields = this.normalizeVaultFields(payload.fields);
    const nowIso = new Date().toISOString();

    const nextItem = {
      id,
      name,
      category,
      note,
      fields,
      created_at: existingById?.created_at || nowIso,
      updated_at: nowIso,
    };

    const envUpdates = new Map();
    const envRemovals = new Set();
    if (existingById) {
      const nextEnvNames = new Set(fields.map(f => f.env_name).filter(Boolean));
      for (const prevField of (existingById.fields || [])) {
        if (prevField.env_name && !nextEnvNames.has(prevField.env_name)) {
          envRemovals.add(prevField.env_name);
        }
      }
    }
    for (const f of fields) {
      if (f.env_name) envUpdates.set(f.env_name, f.value);
    }

    await this.serialize(async () => {
      const nextList = existingById
        ? this.vaultItems.map(item => (item.id === existingById.id ? nextItem : item))
        : [nextItem, ...this.vaultItems.filter(item => item.id !== id)];
      this.vaultItems = nextList;
      await writeJsonFileAtomically(this.vaultPath, { schemaVersion: 1, items: this.vaultItems });
      if (envUpdates.size || envRemovals.size) {
        await writeEnvFileAtomically(this.runtimeEnvPath, envUpdates, envRemovals);
        for (const key of envRemovals) delete process.env[key];
        for (const [key, value] of envUpdates.entries()) process.env[key] = value;
      }
      for (const f of fields) {
        if (f.secret !== false) this.remember(f.value);
      }
    });

    try { this.platform?.rebuildKnowledgeIndex?.(); } catch {}
    this.emit('vault', { id: nextItem.id, action: existingById ? 'updated' : 'created' });

    return {
      ok: true,
      item: {
        ...nextItem,
        fields: nextItem.fields.map(f => ({ ...f, placeholder: `{{vault:${nextItem.id}.${f.key}}}` })),
      },
      placeholders: nextItem.fields.map(f => `{{vault:${nextItem.id}.${f.key}}}`),
    };
  }

  async deleteVaultItem(rawId) {
    const id = String(rawId || '').trim();
    const existing = this.vaultItems.find(item => item.id === id);
    if (!existing) reject('vault_item_not_found', `未找到保险箱条目：${id}`, 404);
    const remaining = this.vaultItems.filter(item => item.id !== id);
    const stillUsedEnv = new Set(remaining.flatMap(item => (item.fields || []).map(f => f.env_name).filter(Boolean)));
    const envRemovals = new Set(
      (existing.fields || []).map(f => f.env_name).filter(name => name && !stillUsedEnv.has(name)),
    );
    await this.serialize(async () => {
      this.vaultItems = remaining;
      await writeJsonFileAtomically(this.vaultPath, { schemaVersion: 1, items: this.vaultItems });
      if (envRemovals.size && existsSync(this.runtimeEnvPath)) {
        await writeEnvFileAtomically(this.runtimeEnvPath, new Map(), envRemovals);
        for (const key of envRemovals) delete process.env[key];
      }
    });
    try { this.platform?.rebuildKnowledgeIndex?.(); } catch {}
    this.emit('vault', { id, action: 'deleted' });
    return { ok: true, deleted: id };
  }

  async listEnvKeys() {
    if (!existsSync(this.runtimeEnvPath)) return { keys: [], path: 'runtime.env' };
    const content = await readFile(this.runtimeEnvPath, 'utf8');
    const { keys } = parseEnvEntries(content);
    return {
      keys: [...keys.keys()].sort().map(name => ({
        name,
        active: process.env[name] !== undefined,
        source: 'runtime.env',
      })),
      path: 'runtime.env',
    };
  }

  async setEnvSecrets(entries, { saveToVault = true, vaultId = '', vaultName = '', vaultCategory = 'env', vaultNote = '' } = {}) {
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
    await this.serialize(async () => {
      await writeEnvFileAtomically(this.runtimeEnvPath, updates, new Set());
      for (const [name, value] of updates.entries()) {
        process.env[name] = value;
        this.remember(value);
      }
    });
    let vaultReceipt = null;
    if (saveToVault) {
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
      vaultReceipt = { id: savedVault.item.id, name: savedVault.item.name, placeholders: savedVault.placeholders };
    }
    const configuredKeys = [...updates.keys()];
    return {
      ok: true,
      target_kind: 'env',
      target_label: '本机凭据保险箱 (runtime.env)',
      configured_keys: configuredKeys,
      ...(vaultReceipt ? { vault_item: vaultReceipt } : {}),
      detail: vaultReceipt
        ? `已安全写入 ${configuredKeys.join('、')} 并存入保险箱「${vaultReceipt.name}」（替代符：${vaultReceipt.placeholders.join('、')}）`
        : `已安全写入 ${configuredKeys.join('、')} 并立即生效`,
    };
  }

  async deleteEnvSecret(rawName) {
    const name = validateEnvName(String(rawName || '').trim());
    await this.serialize(async () => {
      if (existsSync(this.runtimeEnvPath)) {
        await writeEnvFileAtomically(this.runtimeEnvPath, new Map(), new Set([name]));
      }
      delete process.env[name];
      // Also clean single-field vault entry tied solely to this env_name
      const next = [];
      let vaultChanged = false;
      for (const item of this.vaultItems) {
        const fields = (item.fields || []).filter(f => f.env_name !== name);
        if (fields.length !== (item.fields || []).length) {
          vaultChanged = true;
          if (fields.length) next.push({ ...item, fields, updated_at: new Date().toISOString() });
        } else {
          next.push(item);
        }
      }
      if (vaultChanged) {
        this.vaultItems = next;
        await writeJsonFileAtomically(this.vaultPath, { schemaVersion: 1, items: this.vaultItems });
      }
    });
    try { this.platform?.rebuildKnowledgeIndex?.(); } catch {}
    this.emit('vault', { action: 'deleted_env', name });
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
      await writeEnvFileAtomically(fullPath, updates, new Set());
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
        fields: vaultFields,
      });
      return {
        ok: true,
        target_kind: 'vault',
        target_label: `凭据保险箱 · ${saved.item.name}`,
        configured_keys: saved.item.fields.map(f => f.label),
        vault_item: { id: saved.item.id, name: saved.item.name, placeholders: saved.placeholders },
        detail: `已安全存入保险箱「${saved.item.name}」（替代符：${saved.placeholders.join('、')}）`,
      };
    }

    if (kind === 'env') {
      const entries = Array.isArray(payload.entries)
        ? payload.entries
        : Object.entries(fields).map(([name, value]) => ({ name, value }));
      return this.setEnvSecrets(entries, { saveToVault, vaultId, vaultName, vaultCategory: vaultCategory || 'env', vaultNote });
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
            fields: vaultFields,
          });
          result.vault_item = { id: saved.item.id, name: saved.item.name, placeholders: saved.placeholders };
          result.detail = `${result.detail}；已同步存入保险箱「${saved.item.name}」（替代符：${saved.placeholders.join('、')}）`;
        }
      } catch {}
    }
    return result;
  }
}
