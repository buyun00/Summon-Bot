import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { connectionRuntime, modelConnection, ModelCredentialStore, decodeModelToken, isOpenCodeGoConnection,
  localCodexAuthPath, localGrokAuthPath, grokProxyHeaders, localGrokLogin } from '../../bot/src/agent/connections.mjs';
import { clampPercent as clamp } from './quota-summary.mjs';
import { fetchJson } from './directory.mjs';

const number = value => value !== '' && value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null;
const epoch = value => typeof value === 'number' ? value * (value < 1e12 ? 1000 : 1) : Date.parse(value);
const date = value => { const ms = epoch(value); return Number.isFinite(ms) ? new Date(ms).toISOString() : null; };
const at = (value, path) => String(path || '').split('.').filter(Boolean).reduce((item, key) => item?.[key], value);
const windowLabel = minutes => minutes === 10080 ? '每周' : minutes === 300 ? '每 5 小时' : minutes === 1440 ? '每日' : minutes ? `${minutes} 分钟` : '订阅额度';
const amount = (value, currency) => number(value) === null ? null : { amount: number(value), currency };

export function supportsQuota(entry) {
  if (!entry) return false;
  if (['codex', 'grok'].includes(entry.kind)) return true;
  if (isOpenCodeGoConnection(entry, entry.baseUrl)) return true;
  if (entry.balancePath && entry.balanceField) return true;
  try {
    const host = new URL(entry.baseUrl).hostname;
    return entry.provider === 'deepseek' && host === 'api.deepseek.com' || entry.provider === 'openrouter' && host === 'openrouter.ai';
  } catch { return false; }
}

function resolveUsageConnection(id, path, credentials) {
  if (id === 'executor:codex') {
    const connection = { id, kind: 'codex', name: 'Codex', provider: 'openai-codex', api: 'openai-codex-responses',
      baseUrl: 'https://chatgpt.com/backend-api', model: 'gpt-6.1-terra', authMode: 'codex-local', authFile: localCodexAuthPath() };
    return { connection, credentials: new ModelCredentialStore(null, connection) };
  }
  if (id === 'executor:grok') {
    const connection = { id, kind: 'grok', name: 'Grok', provider: 'xai', api: 'openai-responses',
      baseUrl: 'https://cli-chat-proxy.grok.com/v1', model: 'grok-4.7', authMode: 'grok-local', authFile: localGrokAuthPath() };
    return { connection, credentials: new ModelCredentialStore(null, connection) };
  }
  return { connection: modelConnection({ connectionStore: path }, id), credentials };
}

async function readEngineQuota(id, signal, { engines, engineTiers, dataRoot }) {
  const engineId = id.slice('executor:'.length);
  const engine = engines?.get?.(engineId);
  if (!engine?.quota_script) return { source: engine?.name || engineId, windows: [], unsupported: true };
  const scriptAbs = engines.scriptPath(engineId, engine.quota_script);
  const mod = await import(`${pathToFileURL(scriptAbs).href}?t=${Date.now()}`);
  if (typeof mod.readQuota !== 'function') return { source: engine.name, windows: [], unsupported: true };
  const tiers = engineTiers(engineId);
  const model = tiers.standard?.model || Object.values(tiers)[0]?.model || '';
  return await mod.readQuota({ engine, model, signal, dataRoot });
}

async function codexUsage(connection, key, signal) {
  const claims = decodeModelToken(key), accountId = claims['https://api.openai.com/auth']?.chatgpt_account_id;
  const identity = claims.email || claims['https://api.openai.com/profile']?.email || connection.identity || null;
  const usage = await fetchJson('https://chatgpt.com/backend-api/wham/usage', { Authorization: `Bearer ${key}`, ...(accountId ? { 'ChatGPT-Account-Id': accountId } : {}) }, signal);
  const buckets = [{ name: 'Codex', limitId: 'codex', value: usage.rate_limit }, ...(usage.additional_rate_limits || []).map(value => ({ name: value.limit_name || value.metered_feature || '模型', limitId: value.limit_name || value.metered_feature || 'extra', value: value.rate_limit }))];
  const windows = buckets.flatMap(bucket => ['primary_window', 'secondary_window'].flatMap(field => {
    const value = bucket.value?.[field], used = number(value?.used_percent);
    if (!value || used === null) return [];
    return [{ name: `${bucket.name} · ${windowLabel(number(value.limit_window_seconds) / 60)}`, limitId: bucket.limitId, durationMinutes: number(value.limit_window_seconds) === null ? null : number(value.limit_window_seconds) / 60,
      remainingPercent: clamp(100 - used), resetsAt: date(value.reset_at) }];
  }));
  return { source: 'ChatGPT 订阅', plan: usage.plan_type || null, windows, credits: usage.credits?.has_credits ? number(usage.credits.balance) : null,
    unlimited: usage.credits?.unlimited === true, accountId, ...(identity ? { identity } : {}) };
}

async function grokUsage(connection, key, signal) {
  const headers = { Authorization: `Bearer ${key}`, ...grokProxyHeaders(connection) };
  const [billing, settings] = await Promise.all([fetchJson('https://cli-chat-proxy.grok.com/v1/billing?format=credits', headers, signal),
    fetchJson('https://cli-chat-proxy.grok.com/v1/settings', headers, signal).catch(() => null)]);
  const config = billing.config || billing, period = config.currentPeriod;
  const used = number(config.creditUsagePercent), resetsAt = date(period?.end || config.billingPeriodEnd);
  const prepaid = number(config.prepaidBalance?.val ?? config.prepaidBalance);
  const weekly = period?.type === 'USAGE_PERIOD_TYPE_WEEKLY' || period?.periodType === 'USAGE_PERIOD_TYPE_WEEKLY';
  let identity = settings?.email || settings?.user_email || connection.identity || null;
  if (!identity && connection.authMode === 'grok-local' && connection.authFile) {
    try { identity = localGrokLogin(JSON.parse(readFileSync(connection.authFile, 'utf8'))).identity || null; } catch {}
  }
  return { source: 'Grok 订阅', plan: settings?.subscription_tier_display || null,
    windows: used === null ? [] : [{ name: weekly ? '每周共享额度' : '共享额度', durationMinutes: weekly ? 10080 : null, remainingPercent: clamp(100 - used), resetsAt }],
    balance: prepaid === null ? null : amount(prepaid / 100, 'USD'), ...(identity ? { identity } : {}), note: used === null ? '供应商未返回已用比例' : null };
}

async function openCodeGoUsage(headers, signal) {
  let result;
  try {
    result = await fetchJson('https://opencode.ai/inference/go/v1/usage', headers, signal);
  } catch {
    result = await fetchJson('https://opencode.ai/zen/go/v1/usage', headers, signal);
  }
  const root = result?.usage && typeof result.usage === 'object' ? result.usage : result;
  const parseWindow = (raw, name, limitId, durationMinutes) => {
    if (!raw || typeof raw !== 'object') return null;
    const used = number(raw.percent ?? raw.usagePercent);
    if (used === null) return null;
    const resetsAt = raw.resetsAt
      ? date(raw.resetsAt)
      : (number(raw.resetInSec) !== null ? new Date(Date.now() + number(raw.resetInSec) * 1000).toISOString() : null);
    return { name, limitId, durationMinutes, remainingPercent: clamp(100 - used), resetsAt };
  };
  const windows = [
    parseWindow(root?.rolling ?? root?.rolling5h, '每 5 小时', 'primary', 300),
    parseWindow(root?.weekly, '每周', 'primary', 10080),
    parseWindow(root?.monthly, '每月', 'monthly', 43200),
  ].filter(Boolean);
  return { source: 'OpenCode Go 订阅', windows };
}

async function providerBalance(connection, key, headers, signal) {
  if (connection.provider === 'deepseek' && new URL(connection.baseUrl).hostname === 'api.deepseek.com') {
    const result = await fetchJson('https://api.deepseek.com/user/balance', headers, signal);
    return { source: 'DeepSeek 余额', windows: [], balances: (result.balance_infos || []).flatMap(item => { const value = amount(item.total_balance, item.currency); return value ? [value] : []; }) };
  }
  if (connection.provider === 'openrouter' && new URL(connection.baseUrl).hostname === 'openrouter.ai') {
    const result = await fetchJson('https://openrouter.ai/api/v1/credits', headers, signal);
    const total = number(result.data?.total_credits), used = number(result.data?.total_usage);
    return { source: 'OpenRouter 余额', windows: [], balance: total !== null && used !== null ? amount(total - used, 'USD') : null };
  }
  if (connection.balancePath && connection.balanceField) {
    const result = await fetchJson(new URL(connection.balancePath, connection.baseUrl),
      connection.api === 'anthropic-messages' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : headers, signal);
    const balance = amount(at(result, connection.balanceField), connection.balanceCurrency || 'USD');
    if (!balance) throw new Error('余额接口未返回指定的数值字段');
    return { source: '供应商余额接口', windows: [], balance };
  }
  return { source: 'API', windows: [], unsupported: true, note: '此服务未配置余额查询接口，可在设置中补充' };
}

export async function accountUsage(id, signal, sources) {
  if (id.startsWith('executor:') && !['executor:codex', 'executor:grok'].includes(id)) {
    return readEngineQuota(id, signal, sources);
  }
  const { connection, credentials } = resolveUsageConnection(id, sources.path, sources.credentials);
  const runtime = connectionRuntime(connection, credentials);
  const resolved = await runtime.models.getAuth(id, { signal });
  signal.throwIfAborted();
  if (!resolved) throw new Error('尚未配置或授权');
  const key = resolved.auth.apiKey;
  if (connection.kind === 'codex') return codexUsage(connection, key, signal);
  if (connection.kind === 'grok') return grokUsage(connection, key, signal);
  const headers = { Authorization: `Bearer ${key}` };
  if (isOpenCodeGoConnection(connection, connection.baseUrl)) return openCodeGoUsage(headers, signal);
  return providerBalance(connection, key, headers, signal);
}
