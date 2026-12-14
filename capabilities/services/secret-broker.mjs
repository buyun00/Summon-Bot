import { randomBytes, timingSafeEqual } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { reject } from '../platform/contract.mjs';

const ALIAS_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,64}$/;
const QUERY_PARAM_RE = /^[A-Za-z0-9_.-]{1,64}$/;

const FORBIDDEN_GRANT_ENV_NAMES = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'COMSPEC', 'WINDIR', 'TEMP', 'TMP',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'LD_PRELOAD', 'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'SUMMON_DATA_ROOT', 'SUMMON_NATIVE_SEARCH_URL', 'SUMMON_NATIVE_SEARCH_TOKEN',
  'CODEX_HOME', 'GROK_HOME', 'GROK_AUTH_PATH', 'CLAUDE_CONFIG_DIR',
]);

const HOP_HEADERS = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host',
]);

const CLIENT_AUTH_HEADERS = new Set([
  'authorization', 'x-summon-broker-token', 'x-api-key', 'api-key',
]);

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function sameSecret(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function hostMatchesPattern(hostname, pattern) {
  const host = String(hostname || '').trim().toLowerCase();
  const pat = String(pattern || '').trim().toLowerCase();
  if (!host || !pat) return false;
  if (pat.startsWith('*.')) {
    const suffix = pat.slice(1); // ".example.com"
    return host.endsWith(suffix) && host.length > suffix.length;
  }
  return host === pat;
}

function validateUpstreamUrl(rawUpstream, allowedHosts = null) {
  let parsed;
  try {
    parsed = new URL(String(rawUpstream || '').trim());
  } catch {
    reject('invalid_broker_upstream', `api_grants upstream 不是合法的 URL：${rawUpstream}`);
  }
  if (parsed.username || parsed.password) {
    reject('invalid_broker_upstream', 'api_grants upstream 不允许内嵌用户名或密码');
  }
  const hostname = parsed.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    reject('invalid_broker_upstream', `api_grants upstream 必须使用 https://（仅本机回环允许 http://）：${rawUpstream}`);
  }
  if (Array.isArray(allowedHosts) && allowedHosts.length) {
    const allowed = allowedHosts.some(pat => hostMatchesPattern(hostname, pat));
    if (!allowed) {
      reject(
        'broker_host_forbidden',
        `凭据条目配置了域名白名单（${allowedHosts.join(', ')}），禁止代理转发到 ${hostname}`,
        403,
      );
    }
  }
  return parsed;
}

function sendJson(res, status, payload) {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store, no-transform',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}

/**
 * Local Outbound HTTP Secret Broker (Pillar 2, Channel B).
 *
 * Issues short-lived session-scoped grants mounted under Gateway's loopback `/api/internal/broker/:grantId/*`.
 * Child processes and external work engines only receive the local broker URL and an ephemeral fake token;
 * Gateway authenticates the grant, strips client auth headers, enforces upstream host pinning + Vault `allowed_hosts`,
 * injects the real Vault secret server-side, and streams requests/responses without auto-following redirects.
 */
export class SecretBroker {
  constructor({ secrets, redact = v => v, timeoutMs = 180_000 }) {
    this.secrets = secrets;
    this.redact = redact;
    this.timeoutMs = timeoutMs;
    this.grants = new Map(); // grantId -> GrantRecord
    this.sessionGrants = new Map(); // sessionId -> Set<grantId>
  }

  issueGrants({ sessionId, apiGrants, baseUrl }) {
    if (!apiGrants || typeof apiGrants !== 'object' || Array.isArray(apiGrants)) {
      reject('invalid_arguments', 'api_grants must be an object mapping alias names to grant specs');
    }
    if (!baseUrl) {
      reject('broker_unavailable', 'Local secret broker is not ready yet', 503);
    }
    const entries = Object.entries(apiGrants);
    if (!entries.length || entries.length > 12) {
      reject('invalid_arguments', 'api_grants must contain between 1 and 12 entries');
    }

    const issuedIds = [];
    const env = {};
    const ephemeralSecrets = [];
    const supersededEnvNames = new Set();
    const summaries = [];

    try {
      for (const [rawAlias, spec] of entries) {
        const alias = String(rawAlias || '').trim();
        if (!ALIAS_RE.test(alias)) {
          reject('invalid_arguments', `Invalid api_grants alias "${rawAlias}" (use letters, digits, underscores)`);
        }
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
          reject('invalid_arguments', `api_grants.${alias} must be an object with { vault, upstream }`);
        }

        const resolved = spec.vault !== undefined
          ? this.secrets.resolveRef(spec.vault)
          : (typeof spec.env === 'string' && spec.env.trim()
            ? this.secrets.resolveEnvValue(spec.env.trim())
            : null);
        if (!resolved) {
          reject('vault_ref_not_found', `api_grants.${alias} 需要提供有效的 vault 句柄（如 "{{vault:id.key}}"）`, 404);
        }

        const rawUpstream = typeof spec.upstream === 'string' && spec.upstream.trim()
          ? spec.upstream.trim()
          : (typeof spec.base_url === 'string' && spec.base_url.trim()
            ? spec.base_url.trim()
            : resolved.httpPolicy?.base_url || '');
        if (!rawUpstream) {
          reject('invalid_broker_upstream', `api_grants.${alias} 缺少 upstream 目标基地址（如 "https://api.openai.com/v1"）`);
        }
        const upstreamUrl = validateUpstreamUrl(rawUpstream, resolved.httpPolicy?.allowed_hosts || null);

        const authMode = String(spec.auth || 'bearer').trim().toLowerCase();
        if (!['bearer', 'header', 'basic', 'query'].includes(authMode)) {
          reject('invalid_arguments', `api_grants.${alias}.auth 仅支持 bearer | header | basic | query`);
        }

        let headerName = null;
        let headerPrefix = '';
        let queryParam = null;
        let basicUsername = '';

        const rawPrefix = typeof spec.header_prefix === 'string'
          ? spec.header_prefix
          : (typeof spec.prefix === 'string' ? spec.prefix : undefined);

        if (authMode === 'bearer') {
          headerName = typeof spec.header_name === 'string' && spec.header_name.trim()
            ? spec.header_name.trim()
            : 'Authorization';
          headerPrefix = rawPrefix !== undefined ? rawPrefix : 'Bearer ';
        } else if (authMode === 'header') {
          headerName = typeof spec.header_name === 'string' ? spec.header_name.trim() : '';
          if (!headerName || !HEADER_NAME_RE.test(headerName) || HOP_HEADERS.has(headerName.toLowerCase())) {
            reject('invalid_arguments', `api_grants.${alias} auth="header" 需要合法的 header_name`);
          }
          headerPrefix = rawPrefix !== undefined ? rawPrefix : '';
        } else if (authMode === 'basic') {
          headerName = 'Authorization';
          const rawUser = typeof spec.username === 'string' && spec.username.trim()
            ? spec.username.trim()
            : (typeof spec.username_vault === 'string' ? spec.username_vault.trim() : '');
          if (rawUser.includes('{{vault:')) {
            const userRefMatch = rawUser.match(/^\{\{vault:([a-z0-9_-]{1,64}(?:\.[a-z0-9_-]{1,64})?)\}\}$/i);
            if (!userRefMatch) {
              reject('invalid_arguments', `api_grants.${alias} basic 认证的 username 须为纯 {{vault:id.key}} 句柄或普通用户名`);
            }
            const userResolved = this.secrets.resolveRef(userRefMatch[1]);
            validateUpstreamUrl(rawUpstream, userResolved.httpPolicy?.allowed_hosts || null);
            basicUsername = userResolved.value;
            if (userResolved.secret && userResolved.value) ephemeralSecrets.push(userResolved.value);
            if (userResolved.field?.env_name) supersededEnvNames.add(userResolved.field.env_name);
          } else {
            basicUsername = rawUser;
          }
        } else if (authMode === 'query') {
          queryParam = typeof spec.query_param === 'string' ? spec.query_param.trim() : '';
          if (!queryParam || !QUERY_PARAM_RE.test(queryParam)) {
            reject('invalid_arguments', `api_grants.${alias} auth="query" 需要合法的 query_param`);
          }
        }

        if (resolved.field?.env_name) supersededEnvNames.add(resolved.field.env_name);

        if (headerName && (!HEADER_NAME_RE.test(headerName) || HOP_HEADERS.has(headerName.toLowerCase()))) {
          reject('invalid_arguments', `api_grants.${alias}.header_name 不合法：${headerName}`);
        }

        const grantId = randomBytes(12).toString('hex');
        const token = `summon_grant_${randomBytes(24).toString('hex')}`;
        const brokerUrl = `${String(baseUrl).replace(/\/+$/, '')}/api/internal/broker/${grantId}`;

        const upperAlias = alias.toUpperCase();
        const defaultUrlEnv = `SUMMON_API_${upperAlias}_URL`;
        const defaultTokenEnv = `SUMMON_API_${upperAlias}_TOKEN`;
        env[defaultUrlEnv] = brokerUrl;
        env[defaultTokenEnv] = token;

        const envNames = [defaultUrlEnv, defaultTokenEnv];
        for (const [optKey, targetVal] of [['env_url', brokerUrl], ['env_token', token]]) {
          if (typeof spec[optKey] === 'string' && spec[optKey].trim()) {
            const customName = spec[optKey].trim();
            if (!ENV_NAME_RE.test(customName) || FORBIDDEN_GRANT_ENV_NAMES.has(customName.toUpperCase())) {
              reject('invalid_arguments', `api_grants.${alias}.${optKey} 环境变量名不合法或为系统保留名：${customName}`);
            }
            env[customName] = targetVal;
            if (!envNames.includes(customName)) envNames.push(customName);
          }
        }

        this.grants.set(grantId, {
          id: grantId,
          sessionId,
          alias,
          token,
          upstreamUrl,
          authMode,
          headerName,
          headerPrefix,
          queryParam,
          basicUsername,
          secretValue: resolved.value,
          placeholder: resolved.placeholder,
          createdAt: Date.now(),
        });
        issuedIds.push(grantId);
        ephemeralSecrets.push(token);
        if (resolved.secret && resolved.value) ephemeralSecrets.push(resolved.value);
        summaries.push({
          alias,
          upstream: `${upstreamUrl.origin}${upstreamUrl.pathname === '/' ? '' : upstreamUrl.pathname}`,
          auth: authMode,
          url_env: typeof spec.env_url === 'string' && spec.env_url.trim() ? spec.env_url.trim() : defaultUrlEnv,
          token_env: typeof spec.env_token === 'string' && spec.env_token.trim() ? spec.env_token.trim() : defaultTokenEnv,
          all_envs: envNames,
        });
      }

      if (sessionId) {
        let set = this.sessionGrants.get(sessionId);
        if (!set) {
          set = new Set();
          this.sessionGrants.set(sessionId, set);
        }
        for (const id of issuedIds) set.add(id);
      }

      return {
        grantIds: issuedIds,
        env,
        ephemeralSecrets,
        supersededEnvNames: [...supersededEnvNames],
        summaries,
      };
    } catch (error) {
      for (const id of issuedIds) this.grants.delete(id);
      throw error;
    }
  }

  revokeSession(sessionId) {
    const set = this.sessionGrants.get(sessionId);
    if (!set) return;
    for (const id of set) this.grants.delete(id);
    this.sessionGrants.delete(sessionId);
  }

  revokeAll() {
    this.grants.clear();
    this.sessionGrants.clear();
  }

  extractClientToken(req, grant, searchParams) {
    const explicit = req.headers['x-summon-broker-token'];
    if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();

    const auth = req.headers.authorization;
    if (typeof auth === 'string' && auth.trim()) {
      const trimmed = auth.trim();
      const bearer = trimmed.match(/^Bearer\s+(.+)$/i);
      if (bearer?.[1]) return bearer[1].trim();
      const basic = trimmed.match(/^Basic\s+(.+)$/i);
      if (basic?.[1]) {
        try {
          const decoded = Buffer.from(basic[1].trim(), 'base64').toString('utf8');
          const idx = decoded.indexOf(':');
          if (idx >= 0) return decoded.slice(idx + 1);
        } catch {}
      }
      if (trimmed.startsWith('summon_grant_')) return trimmed;
    }

    if (grant.headerName) {
      const customVal = req.headers[grant.headerName.toLowerCase()];
      if (typeof customVal === 'string' && customVal.trim()) {
        const s = customVal.trim();
        if (grant.headerPrefix && s.startsWith(grant.headerPrefix)) {
          return s.slice(grant.headerPrefix.length).trim();
        }
        return s;
      }
    }

    for (const h of ['x-api-key', 'api-key']) {
      const val = req.headers[h];
      if (typeof val === 'string' && val.trim()) return val.trim();
    }

    if (grant.queryParam && searchParams?.has(grant.queryParam)) {
      return String(searchParams.get(grant.queryParam) || '').trim();
    }
    return '';
  }

  handleRequest(req, res, grantId, subpath, searchParams) {
    const grant = this.grants.get(grantId);
    if (!grant) {
      return sendJson(res, 404, { error: 'Broker grant not found or expired', code: 'grant_not_found' });
    }

    const presented = this.extractClientToken(req, grant, searchParams);
    if (!sameSecret(presented, grant.token)) {
      return sendJson(res, 401, { error: 'Invalid broker grant token', code: 'grant_unauthorized' });
    }

    // Reject path traversal segments or scheme/host overrides
    const rawSubpath = typeof subpath === 'string' ? subpath : '';
    if (rawSubpath.includes('..') || rawSubpath.includes('\\') || rawSubpath.startsWith('//')) {
      return sendJson(res, 400, { error: 'Invalid broker request path', code: 'invalid_path' });
    }

    const basePath = grant.upstreamUrl.pathname.replace(/\/+$/, '');
    const joinedPath = rawSubpath
      ? `${basePath}${rawSubpath.startsWith('/') ? rawSubpath : `/${rawSubpath}`}`
      : (basePath || '/');
    const targetUrl = new URL(grant.upstreamUrl.origin);
    targetUrl.pathname = joinedPath;

    // Copy client query params (stripping fake query auth token if present), then inject real query secret if mode=query
    const nextParams = new URLSearchParams(grant.upstreamUrl.search);
    if (searchParams) {
      for (const [k, v] of searchParams.entries()) {
        if (grant.authMode === 'query' && k === grant.queryParam) continue;
        nextParams.append(k, v);
      }
    }
    if (grant.authMode === 'query' && grant.queryParam) {
      nextParams.set(grant.queryParam, grant.secretValue);
    }
    const qs = nextParams.toString();
    if (qs) targetUrl.search = qs;

    // Strict origin pinning invariant
    if (targetUrl.origin !== grant.upstreamUrl.origin) {
      return sendJson(res, 403, { error: 'Upstream origin mismatch', code: 'broker_origin_mismatch' });
    }

    const headers = {};
    const stripHeaderLower = grant.headerName ? grant.headerName.toLowerCase() : null;
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (HOP_HEADERS.has(lower) || CLIENT_AUTH_HEADERS.has(lower) || (stripHeaderLower && lower === stripHeaderLower)) {
        continue;
      }
      headers[k] = v;
    }

    if (grant.authMode === 'bearer' || grant.authMode === 'header') {
      headers[grant.headerName] = `${grant.headerPrefix}${grant.secretValue}`;
    } else if (grant.authMode === 'basic') {
      const encoded = Buffer.from(`${grant.basicUsername}:${grant.secretValue}`, 'utf8').toString('base64');
      headers.Authorization = `Basic ${encoded}`;
    }

    const reqFn = targetUrl.protocol === 'https:' ? httpsRequest : httpRequest;
    const outgoing = reqFn(targetUrl, {
      method: req.method || 'GET',
      headers,
    }, incoming => {
      const outHeaders = {};
      for (const [k, v] of Object.entries(incoming.headers)) {
        if (v === undefined) continue;
        const lower = k.toLowerCase();
        if (HOP_HEADERS.has(lower) || lower === 'set-cookie') continue;
        outHeaders[k] = v;
      }
      outHeaders['Cache-Control'] = 'private, no-store, no-transform';
      outHeaders['X-Content-Type-Options'] = 'nosniff';
      res.writeHead(incoming.statusCode || 502, outHeaders);
      incoming.on('error', () => res.destroy());
      incoming.pipe(res);
    });

    outgoing.setTimeout(this.timeoutMs, () => {
      outgoing.destroy(new Error('Upstream broker request timed out'));
    });

    outgoing.once('error', error => {
      const rawMsg = error?.message || 'Upstream broker request failed';
      const safeMsg = typeof this.redact?.string === 'function'
        ? this.redact.string(rawMsg, { runSecrets: [grant.secretValue, grant.token] })
        : rawMsg.split(grant.secretValue).join('[redacted]');
      sendJson(res, 502, { error: safeMsg, code: 'broker_upstream_error' });
    });

    req.once('error', err => outgoing.destroy(err));
    res.once('close', () => {
      if (!res.writableEnded) outgoing.destroy();
    });

    if (['GET', 'HEAD'].includes(String(req.method || 'GET').toUpperCase())) {
      outgoing.end();
    } else {
      req.pipe(outgoing);
    }
  }
}
