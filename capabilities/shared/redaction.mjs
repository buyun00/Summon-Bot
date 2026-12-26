import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const VAULT_HANDLE_RE = /\{\{vault:[A-Za-z0-9][A-Za-z0-9_-]{0,63}(?:\.[A-Za-z0-9][A-Za-z0-9_-]{0,63})?\}\}/g;
export const PURE_VAULT_HANDLE_RE = /^\{\{vault:[A-Za-z0-9][A-Za-z0-9_-]{0,63}(?:\.[A-Za-z0-9][A-Za-z0-9_-]{0,63})?\}\}$/;

export const SENSITIVE_KEY_RE = /token|api[\s_-]?key|authorization|password|passwd|secret|cookie|credential|private[\s_-]?key|^(?:key|refresh)$/i;
export const TOKEN_METRIC_KEY_RE = /(?:^(?:input|output|total|prompt|completion|cached|cache[_-]?(?:hit|miss|known[_-]?input)?|reasoning|max|min|avg|reserve|context|remaining|used|billed)[_-]?tokens?$|token[_-]?(?:count|limit|budget|usage|window|rate|price|cost)$)/i;

const HOST_SECRET_FILES = Object.freeze([
  'deployment.json',
  'model-credentials.json',
  'relay.json',
  'apns.json',
]);

const SENTINEL_PREFIX = '\x00SVH';
const SENTINEL_SUFFIX = '\x00';
const SENTINEL_RESTORE_RE = /\x00SVH(\d+)\x00/g;

const PEM_BLOCK_RE = /-----BEGIN\s+(?:RSA\s+|EC\s+|DSA\s+|OPENSSH\s+|ENCRYPTED\s+)?PRIVATE\s+KEY-----[\s\S]*?(?:-----END\s+(?:RSA\s+|EC\s+|DSA\s+|OPENSSH\s+|ENCRYPTED\s+)?PRIVATE\s+KEY-----|$)/gi;
const PEM_HEADER_RE = /-----BEGIN\s+(?:RSA\s+|EC\s+|DSA\s+|OPENSSH\s+|ENCRYPTED\s+)?PRIVATE\s+KEY-----/i;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const KNOWN_PREFIX_TOKEN_RE = /\b(?:sk-proj-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|ghu_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9A-Za-z-]{14,}|whk_[A-Za-z0-9_-]{16,}|summon_grant_[A-Za-z0-9_-]{16,})\b/g;
const AUTH_SCHEME_RE = /\b(Bearer|Basic)\s+([^\s,"'\\}\x00;]+)/gi;
const AUTH_ASSIGN_RE = /(["']?authorization["']?\s*[:=]\s*["']?)(?:(Bearer|Basic|Token|Digest)\s+)?([^\s,"'\\}\x00;]+)/gi;
const SECRET_ASSIGN_RE = /(["']?(?:access_token|refresh_token|api[_-]?key|apiKey|password|passwd|secret(?:[_-]?key)?|private[_-]?key|cookie)["']?\s*[:=]\s*["']?)([^\s,"'\\}\x00;]+)/gi;
const BEARER_STRICT_RE = /\bBearer\s+([A-Za-z0-9._~+/-]{20,}=*)(?=$|[\s,"'\\};])/i;
const STRICT_SECRET_ASSIGN_RE = /\b(?:password|passwd|api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key)\s*[:=]\s*["']?([^\s,"'\\}\x00;]{10,})["']?/i;

const LITERAL_PLACEHOLDERS = new Set([
  'null', 'none', 'nil', 'undefined', 'true', 'false', 'empty', 'missing',
  '[redacted]', '[隐私已安全提交]', '[truncated]', 'redacted', 'placeholder',
  'your_api_key', 'your-api-key', 'changeme', 'example',
]);

let activeKernel = null;

export function setActiveRedactionKernel(kernel) {
  activeKernel = typeof kernel === 'function' ? kernel : null;
}

export function getActiveRedactionKernel() {
  return activeKernel;
}

/** True when a value is purely safe vault handle(s), optional auth scheme + handle, or already masked. */
export function isSafeVaultHandleValue(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (LITERAL_PLACEHOLDERS.has(trimmed.toLowerCase()) || /^\*+$/.test(trimmed)) return true;
  const withoutScheme = trimmed.replace(/^(?:Bearer|Basic|Token|Digest)\s+/i, '');
  if (PURE_VAULT_HANDLE_RE.test(withoutScheme)) return true;
  // Also allow strings composed solely of vault handles and punctuation/whitespace (e.g. "user:{{vault:a.b}}")
  const stripped = withoutScheme.replace(VAULT_HANDLE_RE, '').trim();
  return withoutScheme !== stripped && stripped.length === 0;
}

/** True when an assigned token looks like a code variable / env reference rather than a literal secret. */
export function isCodeVarReference(raw) {
  if (typeof raw !== 'string') return true;
  const val = raw.trim().replace(/^["'`]+|["'`;,)\]]+$/g, '');
  if (!val) return true;
  if (val.startsWith(SENTINEL_PREFIX) || val.includes(SENTINEL_PREFIX)) return true;
  if (LITERAL_PLACEHOLDERS.has(val.toLowerCase())) return true;
  if (/^\*+$/.test(val) || /^<[^>]{1,64}>$/.test(val)) return true;
  if (/^\$[A-Za-z_][A-Za-z0-9_.:-]*$/.test(val)) return true; // $k, $env:OPENAI_API_KEY
  if (/^\$\{[A-Za-z_][A-Za-z0-9_.:-]*\}$/.test(val)) return true; // ${OPENAI_API_KEY}
  if (/^%[A-Za-z_][A-Za-z0-9_]*%$/.test(val)) return true; // %OPENAI_API_KEY%
  if (/^(?:process\.env|os\.environ|env|args|opts|options|config|cfg|req|res|ctx|this|self|item|field)\.[A-Za-z0-9_.$[\]'"]+$/i.test(val)) return true;
  if (/^[A-Za-z_][A-Za-z0-9_]*\(\)$/.test(val)) return true; // getKey()
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(val) && !/^(?:AKIA|AIZA)/.test(val)) return true; // ENV_VAR_NAME constant
  return false;
}

const CLOSED_LITERAL_PREFIX_RE = /^(['"])[^'"]*[:=]\1$/;

function freezeVaultHandles(input) {
  if (typeof input !== 'string' || !input.includes('{{vault:')) {
    return { text: input, handles: null };
  }
  const handles = [];
  const text = input.replace(VAULT_HANDLE_RE, match => {
    const idx = handles.length;
    handles.push(match);
    return `${SENTINEL_PREFIX}${idx}${SENTINEL_SUFFIX}`;
  });
  return { text, handles: handles.length ? handles : null };
}

function restoreVaultHandles(input, handles) {
  if (!handles || !handles.length || typeof input !== 'string') return input;
  return input.replace(SENTINEL_RESTORE_RE, (full, idx) => handles[Number(idx)] ?? full);
}

function expandSecretVariants(rawSecrets, minLen = 6) {
  const out = new Set();
  if (!rawSecrets) return [];
  for (const item of rawSecrets) {
    if (typeof item !== 'string') continue;
    if (item.length >= minLen) {
      out.add(item);
      const jsonEscaped = JSON.stringify(item).slice(1, -1);
      if (jsonEscaped && jsonEscaped !== item && jsonEscaped.length >= minLen) out.add(jsonEscaped);
    }
    const trimmed = item.trim();
    if (trimmed.length >= minLen && trimmed !== item) out.add(trimmed);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

function scrubPatterns(input) {
  let text = input
    .replace(PEM_BLOCK_RE, '[redacted]')
    .replace(JWT_RE, '[redacted]')
    .replace(KNOWN_PREFIX_TOKEN_RE, '[redacted]');

  text = text.replace(AUTH_SCHEME_RE, (full, scheme, value) => {
    if (!value || value.length < 6 || isCodeVarReference(value)) return full;
    return `${scheme} [redacted]`;
  });

  text = text.replace(AUTH_ASSIGN_RE, (full, prefix, scheme, value) => {
    if (CLOSED_LITERAL_PREFIX_RE.test(prefix) || !value || value.length < 6 || isCodeVarReference(value)) return full;
    return `${prefix}${scheme ? `${scheme} ` : ''}[redacted]`;
  });

  text = text.replace(SECRET_ASSIGN_RE, (full, prefix, value) => {
    if (CLOSED_LITERAL_PREFIX_RE.test(prefix) || !value || value.length < 6 || isCodeVarReference(value)) return full;
    return `${prefix}[redacted]`;
  });

  return text;
}

/**
 * Redact a string while preserving all valid `{{vault:<id>.<key>}}` handles intact.
 * Pipeline: freeze existing handles -> reverseMap into frozen handles -> scrub registered secrets -> scrub patterns -> restore handles.
 */
export function redactString(input, { secrets = null, runSecrets = null, placeholderMap = null } = {}) {
  if (typeof input !== 'string' || !input) return input;

  // Step 1: Freeze all pre-existing valid {{vault:...}} handles FIRST so neither
  // reverse-mapping nor downstream scrubbers can ever mutate or nest-replace them.
  const frozen = freezeVaultHandles(input);
  let text = frozen.text;
  const handles = frozen.handles;

  // Step 2: Reverse-map known run values into canonical {{vault:...}} handles and
  // immediately freeze each inserted handle sentinel so later entries never touch it.
  if (placeholderMap instanceof Map && placeholderMap.size) {
    const entries = [...placeholderMap.entries()]
      .filter(([val, ph]) => typeof val === 'string' && val.length >= 4 && typeof ph === 'string')
      .sort((a, b) => b[0].length - a[0].length);
    for (const [val, ph] of entries) {
      if (text.includes(val)) {
        const idx = handles.length;
        handles.push(ph);
        text = text.split(val).join(`${SENTINEL_PREFIX}${idx}${SENTINEL_SUFFIX}`);
      }
    }
  }

  // Step 3: Scrub exact known secrets (global >= 6 chars, per-run >= 4 chars)
  const combined = [
    ...expandSecretVariants(runSecrets, 4),
    ...expandSecretVariants(secrets, 6),
  ];
  if (combined.length) {
    const deduped = [...new Set(combined)].sort((a, b) => b.length - a.length);
    for (const secret of deduped) {
      if (secret && text.includes(secret)) text = text.split(secret).join('[redacted]');
    }
  }

  // Step 4: Scrub high-confidence secret formats (never touching frozen sentinels or code var refs)
  text = scrubPatterns(text);

  // Step 5: Restore frozen {{vault:...}} handles verbatim
  return restoreVaultHandles(text, handles);
}

function redactThinkingSignatureValue(raw, key, options, depth) {
  if (typeof raw !== 'string') return redactValue(raw, options, depth + 1, key);
  if (key === 'thinkingSignature' && raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const cleaned = {};
        for (const [subKey, subVal] of Object.entries(parsed)) {
          // Preserve OpenAI Responses reasoning ciphertext verbatim while redacting plaintext summary/content fields.
          if (subKey === 'encrypted_content' && typeof subVal === 'string') {
            cleaned[subKey] = subVal;
          } else {
            const cleanSubKey = typeof subKey === 'string' ? redactString(subKey, options) : subKey;
            cleaned[cleanSubKey] = redactValue(subVal, options, depth + 1, subKey);
          }
        }
        return JSON.stringify(cleaned);
      }
    } catch {
      // Malformed JSON is not a valid provider signature; fall through to standard redaction.
      return redactString(raw, options);
    }
  }
  // Opaque non-JSON provider thinking signatures (e.g. Anthropic / Gemini) inside a thinking block.
  return raw;
}

/**
 * Recursively redact any JSON-serializable value.
 * Preserves valid `{{vault:...}}` handles even when stored under sensitive object keys,
 * and preserves provider-opaque encrypted reasoning ciphertext ONLY inside `type: "thinking"` blocks.
 */
export function redactValue(value, options = {}, depth = 0, key = '') {
  if (value === null || value === undefined) return value;
  if (depth > 32) return '[truncated]';
  if (key && SENSITIVE_KEY_RE.test(key) && !TOKEN_METRIC_KEY_RE.test(key)) {
    if (typeof value === 'string') {
      if (isSafeVaultHandleValue(value) || isCodeVarReference(value)) {
        return redactString(value, options);
      }
      return '[redacted]';
    }
    if (typeof value === 'number') return '[redacted]';
  }
  if (typeof value === 'string') return redactString(value, options);
  if (Array.isArray(value)) return value.map(item => redactValue(item, options, depth + 1, key));
  if (typeof value === 'object') {
    const isThinkingBlock = value.type === 'thinking';
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (isThinkingBlock && typeof v === 'string' && (k === 'thinkingSignature' || k === 'signature')) {
        out[k] = redactThinkingSignatureValue(v, k, options, depth);
        continue;
      }
      if (isThinkingBlock && k === 'encrypted_content' && typeof v === 'string') {
        out[k] = v;
        continue;
      }
      const cleanKey = typeof k === 'string' ? redactString(k, options) : k;
      out[cleanKey] = redactValue(v, options, depth + 1, k);
    }
    return out;
  }
  return value;
}

/**
 * Detect whether a text contains a plaintext secret (ignoring valid `{{vault:...}}` handles).
 * `strict: true` is designed for user chat input (registered secrets, PEM, known token prefixes, JWT, Bearer >= 20 chars).
 * `strict: false` also flags explicit `password=...` / `api_key=...` literal assignments (for memory/knowledge/save_file).
 */
export function detectPlaintextSecret(raw, { secrets = null, strict = false } = {}) {
  if (typeof raw !== 'string' || !raw) return null;
  const frozen = freezeVaultHandles(raw);
  const text = frozen.text;

  const registered = expandSecretVariants(secrets ?? activeKernel?.allSecrets?.(), 6);
  for (const secret of registered) {
    if (secret && text.includes(secret)) {
      return { kind: 'registered_secret', label: '已保存的凭据真值' };
    }
  }
  if (PEM_HEADER_RE.test(text)) {
    return { kind: 'private_key', label: '私钥块' };
  }
  KNOWN_PREFIX_TOKEN_RE.lastIndex = 0;
  if (KNOWN_PREFIX_TOKEN_RE.test(text)) {
    KNOWN_PREFIX_TOKEN_RE.lastIndex = 0;
    return { kind: 'api_key', label: 'API Key / Token' };
  }
  JWT_RE.lastIndex = 0;
  if (JWT_RE.test(text)) {
    JWT_RE.lastIndex = 0;
    return { kind: 'jwt', label: 'JWT 令牌' };
  }
  const bearerMatch = text.match(BEARER_STRICT_RE);
  if (bearerMatch && !isCodeVarReference(bearerMatch[1])) {
    return { kind: 'bearer_token', label: 'Bearer 令牌' };
  }
  if (!strict) {
    const assignMatch = text.match(STRICT_SECRET_ASSIGN_RE);
    if (assignMatch && !isCodeVarReference(assignMatch[1])) {
      return { kind: 'credential_assignment', label: '明文密码/密钥赋值' };
    }
  }
  return null;
}

/**
 * Convenience string redactor wired automatically to the active gateway RedactionKernel when available.
 */
export function redactText(raw, options = {}) {
  if (typeof raw !== 'string' || !raw) return raw;
  if (activeKernel && !options.secrets) {
    return activeKernel.string(raw, options);
  }
  return redactString(raw, options);
}

/**
 * Convenience value redactor wired automatically to the active gateway RedactionKernel when available.
 */
export function redactData(value, options = {}) {
  if (value === undefined) return undefined;
  if (activeKernel && !options.secrets) {
    return activeKernel(value, options);
  }
  return redactValue(value, options);
}

/**
 * Sliding-window stream redactor preventing secrets split across pipe chunks from leaking.
 */
export function createStreamRedactor({ redact, getHoldbackBytes = () => 256, idleFlushMs = 60, onEmit }) {
  let pending = '';
  let timer = null;
  let closed = false;

  const clearIdle = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const emitChunk = text => {
    if (!text) return;
    onEmit(redact(text));
  };

  const scheduleIdle = () => {
    clearIdle();
    if (closed || !pending || idleFlushMs <= 0) return;
    // Do not prematurely flush an incomplete PEM private key block while streaming
    if (PEM_HEADER_RE.test(pending) && !/-----END\s+[A-Z0-9 ]*PRIVATE\s+KEY-----/i.test(pending) && pending.length < 8192) {
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      if (!pending || closed) return;
      const out = pending;
      pending = '';
      emitChunk(out);
    }, idleFlushMs);
    timer.unref?.();
  };

  return {
    push(chunk) {
      if (closed || typeof chunk !== 'string' || !chunk) return;
      clearIdle();
      pending += chunk;

      // If an unclosed PEM block is being streamed, keep buffering up to 8KB so the entire block is redacted cleanly.
      const hasOpenPem = PEM_HEADER_RE.test(pending) && !/-----END\s+[A-Z0-9 ]*PRIVATE\s+KEY-----/i.test(pending);
      if (hasOpenPem && pending.length < 8192) {
        return;
      }

      // Line-safe commit: complete lines never split single-line secrets, and newlines are natural flush points.
      const lastNl = pending.lastIndexOf('\n');
      if (lastNl >= 0 && !hasOpenPem) {
        const complete = pending.slice(0, lastNl + 1);
        pending = pending.slice(lastNl + 1);
        emitChunk(complete);
        if (pending) scheduleIdle();
        return;
      }

      // Very long single line without newline: redact full buffer first so secrets crossing
      // the cut point are caught immediately, while holding back the trailing window for
      // any incomplete secret whose second half arrives in the next chunk.
      const holdback = Math.min(2048, Math.max(128, Number(getHoldbackBytes?.()) || 256));
      if (pending.length > holdback * 2) {
        const cleaned = redact(pending);
        if (cleaned.length > holdback) {
          const safePrefix = cleaned.slice(0, cleaned.length - holdback);
          pending = cleaned.slice(cleaned.length - holdback);
          onEmit(safePrefix);
        } else {
          pending = cleaned;
        }
      }
      scheduleIdle();
    },
    flush() {
      clearIdle();
      if (!pending) return;
      const out = pending;
      pending = '';
      emitChunk(out);
    },
    close() {
      this.flush();
      closed = true;
    },
  };
}

function collectSecretsFromObject(value, target, key = '') {
  if (typeof value === 'string') {
    if (/token|api[_-]?key|apiKey|authorization|password|passwd|secret|nodeSecret|userToken|^(?:key|refresh)$/i.test(key) && value.length >= 6 && !isSafeVaultHandleValue(value)) {
      target.add(value);
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectSecretsFromObject(item, target, key);
    return;
  }
  for (const [childKey, child] of Object.entries(value)) {
    if (childKey === 'headersEnv' && child && typeof child === 'object') {
      for (const name of Object.values(child)) {
        if (typeof name === 'string' && process.env[name]) target.add(process.env[name]);
      }
    }
    if (childKey === 'env' && typeof child === 'string' && process.env[child]) {
      target.add(process.env[child]);
    }
    collectSecretsFromObject(child, target, childKey);
  }
}

/**
 * Create the single shared host RedactionKernel.
 * Caches host secret JSON files by mtime so calls avoid repeated synchronous disk reads.
 */
export function createRedactionKernel(config = {}) {
  const model = config.model ?? config;
  const extraSecrets = typeof config.extraSecrets === 'function' ? config.extraSecrets : null;
  const seedSecrets = new Set();
  collectSecretsFromObject(config, seedSecrets);
  if (model?.apiKeyEnv && process.env[model.apiKeyEnv]) seedSecrets.add(process.env[model.apiKeyEnv]);

  const configDir = config.configDir
    ? resolve(config.configDir)
    : (model?.connectionStore ? dirname(resolve(model.connectionStore)) : null);
  const watchedFiles = configDir ? HOST_SECRET_FILES.map(name => resolve(configDir, name)) : [];
  const fileCache = new Map(); // path -> { mtimeMs, size, secrets: Set<string> }

  function refresh() {
    let readable = true;
    for (const filePath of watchedFiles) {
      let info;
      try {
        info = statSync(filePath);
      } catch (error) {
        if (error?.code === 'ENOENT') {
          fileCache.delete(filePath);
          continue;
        }
        readable = false;
        continue;
      }
      const cached = fileCache.get(filePath);
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) continue;
      try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
        const extracted = new Set();
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          collectSecretsFromObject(parsed, extracted);
          fileCache.set(filePath, { mtimeMs: info.mtimeMs, size: info.size, secrets: extracted });
        } else {
          readable = false;
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') readable = false;
      }
    }
    return readable;
  }

  function allSecrets(extra = null) {
    refresh();
    const out = new Set(seedSecrets);
    for (const entry of fileCache.values()) {
      for (const s of entry.secrets) out.add(s);
    }
    if (extraSecrets) {
      try {
        for (const s of extraSecrets() || []) if (typeof s === 'string' && s) out.add(s);
      } catch {}
    }
    if (extra) {
      for (const s of extra) if (typeof s === 'string' && s) out.add(s);
    }
    return out;
  }

  function maxSecretLength(extra = null) {
    let max = 128;
    for (const s of allSecrets(extra)) {
      if (s.length > max) max = s.length;
    }
    return Math.min(1024, max);
  }

  const clean = (value, opts = {}) => {
    if (value === undefined) return undefined;
    const secrets = allSecrets();
    const cloned = typeof value === 'string' ? value : JSON.parse(JSON.stringify(value));
    return redactValue(cloned, {
      secrets,
      runSecrets: opts?.runSecrets || null,
      placeholderMap: opts?.placeholderMap || null,
    });
  };

  clean.string = (text, opts = {}) => {
    if (typeof text !== 'string' || !text) return text;
    return redactString(text, {
      secrets: allSecrets(),
      runSecrets: opts?.runSecrets || null,
      placeholderMap: opts?.placeholderMap || null,
    });
  };

  clean.error = (value, message = 'The Summon host could not complete this operation') => {
    if (refresh()) return clean(value);
    if (typeof value === 'string') return message;
    const { status, code } = value || {};
    return clean({ status, code, message });
  };

  clean.detectSecret = (text, opts = {}) => detectPlaintextSecret(text, {
    secrets: allSecrets(opts?.extraSecrets || null),
    strict: opts?.strict === true,
  });

  clean.allSecrets = allSecrets;
  clean.maxSecretLength = maxSecretLength;
  clean.refresh = refresh;
  clean.createStream = ({ runSecrets = null, placeholderMap = null, idleFlushMs = 60, onEmit }) => createStreamRedactor({
    redact: chunk => clean.string(chunk, { runSecrets, placeholderMap }),
    getHoldbackBytes: () => maxSecretLength(runSecrets),
    idleFlushMs,
    onEmit,
  });

  return clean;
}
