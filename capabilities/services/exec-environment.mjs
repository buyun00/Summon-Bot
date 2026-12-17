import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { cleanEnvironment } from '../../bot/src/runtime/process-tools.mjs';
import { botRootDir } from '../bot-management/folders.mjs';
import { hostExperiencePath, hostProfilePath, roomMemoryPath } from '../memory/store.mjs';
import { capabilitiesMemoryPath } from '../engines/capability-profile.mjs';
import { extraToolDirs } from '../engines/service.mjs';
import { capabilitiesDataRoot } from '../skills/service.mjs';
import { knowledgeDataRoot, knowledgeIndexPath } from '../knowledge/service.mjs';
import { reject } from '../platform/contract.mjs';
import { plain } from './exec-records.mjs';

const envNameRe = /^[A-Za-z_][A-Za-z0-9_]*$/;

function setServicePaths(env, secrets, {
  dataRoot, botId, releaseRoot, originRoomId, nativeSearch, cognitionQuery, autonomousIsolation, sessionWorkspaces,
}) {
  if (sessionWorkspaces?.roomWorkspace?.path) {
    env.SUMMON_ROOM_WORKSPACE = sessionWorkspaces.roomWorkspace.path;
  }
  if (Array.isArray(sessionWorkspaces?.attachedWorkspaces) && sessionWorkspaces.attachedWorkspaces.length) {
    if (sessionWorkspaces.attachedWorkspaces[0]?.path) {
      env.SUMMON_CODE_WORKSPACE = sessionWorkspaces.attachedWorkspaces[0].path;
    }
    try {
      env.SUMMON_ATTACHED_WORKSPACES = JSON.stringify(sessionWorkspaces.attachedWorkspaces.map(w => ({
        id: w.id, name: w.name, path: w.path, write: w.write !== false,
      })));
    } catch {}
  }
  if (Array.isArray(sessionWorkspaces?.mountedWorkspaces) && sessionWorkspaces.mountedWorkspaces.length) {
    try {
      env.SUMMON_MOUNTED_WORKSPACES = JSON.stringify(sessionWorkspaces.mountedWorkspaces.map(w => ({
        id: w.id, name: w.name, path: w.path, write: w.write !== false, role: w.role || 'attached',
      })));
    } catch {}
  }
  if (dataRoot && !autonomousIsolation) {
    env.SUMMON_CAPABILITIES_DIR = capabilitiesDataRoot(dataRoot);
    env.SUMMON_KNOWLEDGE_DIR = knowledgeDataRoot(dataRoot);
    env.SUMMON_KNOWLEDGE_INDEX_FILE = knowledgeIndexPath(dataRoot);
    env.SUMMON_HOST_PROFILE_FILE = hostProfilePath(dataRoot);
    env.SUMMON_HOST_EXPERIENCE_FILE = hostExperiencePath(dataRoot);
    env.SUMMON_CAPABILITIES_MEMORY_FILE = capabilitiesMemoryPath(dataRoot);
    if (originRoomId) {
      try { env.SUMMON_PROJECT_MEMORY_FILE = roomMemoryPath(dataRoot, originRoomId); } catch {}
    }
    if (botId) env.SUMMON_BOT_DIR = botRootDir(dataRoot, botId);
  }
  if (releaseRoot) {
    if (!autonomousIsolation) {
      const cliPath = join(resolve(releaseRoot), 'capabilities', 'services', 'summon-native-search.mjs');
      if (existsSync(cliPath)) env.SUMMON_NATIVE_SEARCH_CLI = cliPath;
    }
    const cogCliPath = join(resolve(releaseRoot), 'capabilities', 'services', 'summon-cognition-query.mjs');
    if (existsSync(cogCliPath)) env.SUMMON_COGNITION_QUERY_CLI = cogCliPath;
  }
  if (!autonomousIsolation && nativeSearch?.url && nativeSearch?.token) {
    env.SUMMON_NATIVE_SEARCH_URL = nativeSearch.url;
    env.SUMMON_NATIVE_SEARCH_TOKEN = nativeSearch.token;
    secrets.push(nativeSearch.token);
  }
  if (cognitionQuery?.url && cognitionQuery?.token) {
    env.SUMMON_COGNITION_QUERY_URL = cognitionQuery.url;
    env.SUMMON_COGNITION_QUERY_TOKEN = cognitionQuery.token;
    secrets.push(cognitionQuery.token);
  }
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
  const existing = (env[pathKey] || '').split(delimiter).filter(Boolean);
  env[pathKey] = [...new Set([...existing, ...extraToolDirs()])].join(delimiter);
}

function addBindings(rawEnv, env, secretsService, trackResolved, resolveEnvSlot) {
  const entries = Array.isArray(rawEnv)
    ? rawEnv.map(name => [String(name || '').trim(), { env: String(name || '').trim() }])
    : plain(rawEnv)
      ? Object.entries(rawEnv)
      : reject('invalid_arguments', 'env must be an array of env names or { KEY: "{{vault:<id>.<key>}}" | "VAR" } map');
  for (const [rawKey, spec] of entries) {
    const key = String(rawKey || '').trim();
    if (!envNameRe.test(key)) {
      reject('invalid_arguments', `Invalid environment variable name: ${key}`);
    }
    if (typeof spec === 'string' && spec.trim().startsWith('{{vault:')) {
      if (!secretsService?.resolveRef) reject('secrets_unavailable', 'Vault service is unavailable', 503);
      const hit = secretsService.resolveRef(spec.trim());
      env[key] = hit.value;
      trackResolved(hit.value, hit.placeholder, hit.secret);
      continue;
    }
    if (plain(spec) && typeof spec.vault === 'string' && spec.vault.trim()) {
      if (!secretsService?.resolveRef) reject('secrets_unavailable', 'Vault service is unavailable', 503);
      const hit = secretsService.resolveRef(spec.vault.trim());
      env[key] = hit.value;
      trackResolved(hit.value, hit.placeholder, hit.secret);
      continue;
    }
    const envRef = typeof spec === 'string'
      ? spec.trim()
      : (plain(spec) && typeof spec.env === 'string' ? spec.env.trim() : '');
    if (!envRef || !envNameRe.test(envRef)) {
      reject('invalid_arguments', `Invalid env binding for ${key}: pass a {{vault:<id>.<key>}} handle or configured env name`);
    }
    const val = resolveEnvSlot(envRef, true);
    env[key] = val;
  }
}

export function buildSafeEnv(rawEnv, optionalEnv = null, dataRoot = null, botId = null, releaseRoot = null, nativeSearch = null, originRoomId = null, secretsService = null, { cognitionQuery = null, autonomousIsolation = false, sessionWorkspaces = null } = {}) {
  const env = cleanEnvironment();
  if (env.PYTHONUTF8 === undefined) env.PYTHONUTF8 = '1';
  if (env.PYTHONIOENCODING === undefined) env.PYTHONIOENCODING = 'utf-8';
  for (const key of ['CODEX_HOME', 'GROK_HOME', 'GROK_AUTH_PATH', 'CLAUDE_CONFIG_DIR', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const secrets = [];
  const placeholderMap = new Map();
  const trackResolved = (val, placeholder = null, isSecret = true) => {
    if (typeof val !== 'string' || !val) return;
    if (isSecret && val.length >= 4) secrets.push(val);
    if (placeholder && ((isSecret && val.length >= 4) || val.length >= 6)) {
      placeholderMap.set(val, placeholder);
    }
  };
  const resolveEnvSlot = (name, required) => {
    const vaultHit = secretsService?.resolveEnvValue?.(name) || null;
    if (vaultHit) {
      trackResolved(vaultHit.value, vaultHit.placeholder, vaultHit.secret);
      return vaultHit.value;
    }
    const hostVal = process.env[name];
    if (hostVal !== undefined) {
      if (hostVal) secrets.push(hostVal);
      return hostVal;
    }
    if (required) {
      reject('secret_missing', `环境变量 ${name} 尚未在凭据保险箱中配置（可通过 env: { ${name}: "{{vault:<id>.<key>}}" } 直接绑定保险箱字段）`, 409);
    }
    return undefined;
  };
  setServicePaths(env, secrets, {
    dataRoot, botId, releaseRoot, originRoomId, nativeSearch, cognitionQuery, autonomousIsolation, sessionWorkspaces,
  });

  // Autonomous experiments NEVER receive host optionalEnv/deploy/prod credentials!
  if (!autonomousIsolation && Array.isArray(optionalEnv)) {
    for (const rawName of optionalEnv) {
      const name = String(rawName || '').trim();
      if (!envNameRe.test(name)) continue;
      const val = resolveEnvSlot(name, false);
      if (val !== undefined) env[name] = val;
    }
  }
  if (rawEnv != null && !autonomousIsolation) addBindings(rawEnv, env, secretsService, trackResolved, resolveEnvSlot);
  return { env, secrets, placeholderMap };
}

export async function hostCredentialPaths(dataRoot) {
  const home = homedir();
  const paths = [
    join(dataRoot, 'config'),
    resolve(process.env.CODEX_HOME || join(home, '.codex'), 'auth.json'),
    process.env.GROK_AUTH_PATH || resolve(process.env.GROK_HOME || join(home, '.grok'), 'auth.json'),
    resolve(process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'), '.credentials.json'),
    join(home, '.claude.json'),
    join(home, '.local', 'share', 'opencode', 'auth.json'),
    ...['.ssh', '.aws', '.azure', '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.config/gcloud'].map(n => join(home, n)),
  ];
  const resolved = await Promise.all(paths.map(p => realpath(p).catch(() => null)));
  return [...paths, ...resolved.filter(Boolean)];
}

export function resolveVaultText(runner, text, secretsAcc, placeholderMap) {
  if (typeof text !== 'string' || !text.includes('{{vault:') || !runner.secrets?.resolvePlaceholders) return text;
  const res = runner.secrets.resolvePlaceholders(text);
  for (const s of res.secrets) secretsAcc.push(s);
  for (const [val, ph] of res.placeholderMap.entries()) placeholderMap.set(val, ph);
  return res.text;
}

export function attachBrokerGrants(runner, sessionId, apiGrants, env, secrets) {
  if (apiGrants === undefined || apiGrants === null) return [];
  if (!runner.secretBroker) {
    reject('broker_unavailable', 'Local HTTP secret broker is unavailable', 503);
  }
  const issued = runner.secretBroker.issueGrants({
    sessionId,
    apiGrants,
    baseUrl: runner.getGatewayBaseUrl?.() || null,
  });
  // Drop any colliding plaintext env_slots vars for credentials now routed via Broker.
  for (const envName of (issued.supersededEnvNames || [])) {
    if (envName && !(envName in issued.env)) delete env[envName];
  }
  Object.assign(env, issued.env);
  for (const s of issued.ephemeralSecrets) secrets.push(s);
  return issued.summaries;
}
