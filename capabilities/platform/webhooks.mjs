import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { summonHubRoomId } from '../bot-management/roles.mjs';
import { redactData, redactText } from '../shared/redaction.mjs';
import { idOf, keyOf, reject } from './contract.mjs';

export const webhookRecords = 'room-webhooks';
export const webhookDedupRecords = 'room-webhook-dedup';
export const webhookLogRecords = 'room-webhook-logs';

const VALID_MODES = new Set(['notify', 'event']);
const SHORT_ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const SHORT_ID_LENGTH = 10;
const SHORT_ID_PATTERN = /^[a-z0-9]{6,24}$/;
const MAX_DEDUP_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_LOGS_PER_WEBHOOK = 20;

function sha256Hex(value) {
  return createHash('sha256').update(String(value || '')).digest('hex');
}

function constantEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function generateWebhookToken() {
  return `whk_${randomBytes(24).toString('base64url')}`;
}

function generateShortId(taken = new Set()) {
  for (let attempt = 0; attempt < 32; attempt++) {
    const bytes = randomBytes(SHORT_ID_LENGTH);
    let out = '';
    for (let i = 0; i < SHORT_ID_LENGTH; i++) {
      out += SHORT_ID_ALPHABET[bytes[i] % SHORT_ID_ALPHABET.length];
    }
    if (!taken.has(out)) return out;
  }
  return randomBytes(8).toString('hex');
}

function previewToken(raw) {
  if (typeof raw !== 'string' || raw.length < 12) return 'whk_****';
  return `${raw.slice(0, 8)}…${raw.slice(-4)}`;
}

function cleanName(value) {
  const s = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!s || s.length > 80) reject('invalid_webhook', 'Webhook 名称须为 1–80 个字符');
  return s;
}

function cleanInstructions(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') reject('invalid_webhook', '处理说明须为文本');
  return value.trim().slice(0, 1000);
}

function readHubBinding(dataRoot) {
  if (typeof dataRoot !== 'string' || !dataRoot.trim()) return null;
  try {
    const raw = JSON.parse(readFileSync(join(resolve(dataRoot), 'config', 'relay.json'), 'utf8'));
    const hubUrl = typeof raw?.hubUrl === 'string' ? raw.hubUrl.trim().replace(/\/+$/, '') : '';
    const nodeId = typeof raw?.nodeId === 'string' ? raw.nodeId.trim() : '';
    if (!hubUrl || !/^https?:\/\//i.test(hubUrl) || !nodeId) return null;
    return { hubUrl, nodeId };
  } catch {
    return null;
  }
}

function previewPayload(payload) {
  let raw = '';
  if (typeof payload === 'string') {
    raw = payload;
  } else {
    try { raw = JSON.stringify(payload); }
    catch { raw = String(payload ?? ''); }
  }
  const redacted = redactText(raw).replace(/\s+/g, ' ').trim();
  return redacted.length > 240 ? `${redacted.slice(0, 239)}…` : redacted;
}

function buildCurlExample({ url, token, mode }) {
  const sample = mode === 'event'
    ? '{"event":"demo","summary":"已接入 Summon Bot 外部事件"}'
    : '{"title":"测试通知","body":"已接入 Summon Bot"}';
  return `curl -X POST "${url}" -H "Content-Type: application/json" -H "X-Webhook-Token: ${token}" -H "X-Idempotency-Key: evt-001" -d '${sample}'`;
}

function formatNotifyPayload(payload) {
  if (typeof payload === 'string') return payload.trim().slice(0, 16000);
  if (!payload || typeof payload !== 'object') return '';
  if (typeof payload.text === 'string' && payload.text.trim()) {
    return payload.text.trim().slice(0, 16000);
  }
  const title = typeof payload.title === 'string' ? payload.title.trim() : '';
  const body = typeof payload.body === 'string'
    ? payload.body.trim()
    : (typeof payload.message === 'string' ? payload.message.trim() : '');
  if (title || body) {
    return [title, body].filter(Boolean).join('\n').slice(0, 16000);
  }
  try {
    return JSON.stringify(payload, null, 2).slice(0, 16000);
  } catch {
    return '';
  }
}

export class WebhookManager {
  constructor(platform) {
    this.platform = platform;
  }

  allRecords() {
    return this.platform.store.list(webhookRecords);
  }

  ensureShortId(record, taken = null) {
    if (!record) return null;
    if (typeof record.short_id === 'string' && SHORT_ID_PATTERN.test(record.short_id)) {
      return record;
    }
    const used = taken || new Set(this.allRecords().map(item => item.short_id).filter(Boolean));
    const short_id = generateShortId(used);
    used.add(short_id);
    return this.platform.store.save(webhookRecords, { id: record.id, short_id });
  }

  hubBinding() {
    return readHubBinding(this.platform.dataRoot);
  }

  sanitize(record, hub = this.hubBinding()) {
    if (!record) return null;
    const ensured = this.ensureShortId(record);
    const shortId = ensured.short_id;
    const shortPath = `/h/${encodeURIComponent(shortId)}`;
    const ingestPath = `/api/webhooks/${encodeURIComponent(ensured.id)}/ingest`;
    const hubUrl = hub ? `${hub.hubUrl}${shortPath}` : null;
    const vaultId = `webhook_${shortId}`;
    const hasVaultEntry = Boolean(this.platform.secrets?.vaultItems?.some(item => item.id === vaultId));
    return {
      id: ensured.id,
      short_id: shortId,
      room_id: ensured.room_id,
      name: ensured.name,
      mode: ensured.mode,
      bot_id: ensured.bot_id || null,
      push_apns: ensured.push_apns !== false,
      enabled: ensured.enabled !== false,
      instructions: ensured.instructions || '',
      token_preview: ensured.token_preview || 'whk_****',
      ingest_path: ingestPath,
      short_path: shortPath,
      hub_url: hubUrl,
      ...(hasVaultEntry ? {
        vault_id: vaultId,
        vault_placeholders: {
          url: `{{vault:${vaultId}.url}}`,
          token: `{{vault:${vaultId}.token}}`,
        },
      } : {}),
      revision: ensured.revision ?? 1,
      created_at: ensured.created_at,
      updated_at: ensured.updated_at,
      last_triggered_at: ensured.last_triggered_at || null,
      last_status: ensured.last_status || null,
      trigger_count: ensured.trigger_count || 0,
    };
  }

  syncVaultEntry(room, view, token) {
    if (!this.platform.secrets?.saveVaultItem || !view?.short_id || !token) return null;
    const vaultId = `webhook_${view.short_id}`;
    const targetUrl = view.hub_url || `http://127.0.0.1:8787${view.ingest_path}`;
    return this.platform.secrets.saveVaultItem({
      id: vaultId,
      name: `Webhook · ${view.name}`,
      category: 'api',
      note: `群「${room.name || room.id}」入站钩子（${view.short_id}），自动由 manage_webhooks 同步`,
      fields: [
        { key: 'url', label: '钩子地址', value: targetUrl, secret: false },
        { key: 'token', label: 'Bearer 令牌', value: token, secret: true },
      ],
    }).catch(() => {});
  }

  syncVaultMetadataIfPresent(room, view) {
    if (!this.platform.secrets?.saveVaultItem || !view?.short_id) return null;
    const vaultId = `webhook_${view.short_id}`;
    const existing = this.platform.secrets.vaultItems?.find(item => item.id === vaultId);
    const existingToken = existing?.fields?.find(f => f.key === 'token')?.value;
    if (!existingToken) return null;
    return this.syncVaultEntry(room, view, existingToken);
  }

  removeVaultEntry(shortId) {
    if (!this.platform.secrets?.deleteVaultItem || !shortId) return null;
    const vaultId = `webhook_${shortId}`;
    if (!this.platform.secrets.vaultItems?.some(item => item.id === vaultId)) return null;
    return this.platform.secrets.deleteVaultItem(vaultId).catch(() => {});
  }

  resolveRoom(roomId) {
    const id = idOf(roomId, 'room');
    const room = this.platform.store.get('rooms', id);
    if (!room) reject('room_not_found', '会话不存在', 404);
    return room;
  }

  resolveWebhookInRoom(room, idOrShort) {
    if (typeof idOrShort !== 'string' || !idOrShort.trim()) {
      reject('webhook_not_found', 'Webhook 不存在', 404);
    }
    const key = idOrShort.trim();
    const direct = this.platform.store.get(webhookRecords, key);
    if (direct && direct.room_id === room.id) return this.ensureShortId(direct);
    const inRoom = this.allRecords().filter(item => item.room_id === room.id).map(item => this.ensureShortId(item));
    const exactShort = inRoom.find(item => item.short_id === key);
    if (exactShort) return exactShort;
    const prefixed = inRoom.filter(item => item.id.startsWith(key) || item.short_id.startsWith(key));
    if (prefixed.length === 1) return prefixed[0];
    reject('webhook_not_found', 'Webhook 不存在', 404);
  }

  findByIdOrShort(idOrShort) {
    if (typeof idOrShort !== 'string' || !idOrShort.trim()) return null;
    const key = idOrShort.trim();
    const direct = this.platform.store.get(webhookRecords, key);
    if (direct) return this.ensureShortId(direct);
    const byShort = this.allRecords().find(item => item.short_id === key);
    return byShort ? this.ensureShortId(byShort) : null;
  }

  resolveBotId(room, rawBotId, mode) {
    if (rawBotId === null || rawBotId === undefined || rawBotId === '') {
      if (mode === 'notify') return null;
      const fallback = room.lead_bot_id && room.members.includes(room.lead_bot_id)
        ? room.lead_bot_id
        : (room.members || []).find(m => m !== 'user');
      if (!fallback) reject('no_target_bot', '事件模式 Webhook 需要群内至少有一位 Bot 成员');
      return fallback;
    }
    if (typeof rawBotId !== 'string' || !rawBotId.trim() || rawBotId === 'user') {
      reject('invalid_bot', '目标 Bot 无效');
    }
    const botId = rawBotId.trim();
    if (!room.members.includes(botId)) {
      reject('bot_not_in_room', '目标 Bot 必须是当前会话成员');
    }
    const bot = this.platform.store.get('platform-bots', botId);
    if (!bot || bot.archivedAt) reject('bot_unavailable', '目标 Bot 不可用');
    return botId;
  }

  listForRoom(roomId) {
    const room = this.resolveRoom(roomId);
    const hub = this.hubBinding();
    return this.allRecords()
      .filter(item => item.room_id === room.id)
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .map(item => this.sanitize(item, hub));
  }

  exportSyncList() {
    const all = this.allRecords();
    const taken = new Set(all.map(item => item.short_id).filter(Boolean));
    const hooks = [];
    for (const raw of all) {
      const item = this.ensureShortId(raw, taken);
      const room = this.platform.store.get('rooms', item.room_id);
      if (!room) continue;
      hooks.push({
        shortId: item.short_id,
        webhookId: item.id,
        roomId: item.room_id,
        tokenHash: item.token_hash,
        enabled: item.enabled !== false && !room.archivedAt,
      });
    }
    return { hooks };
  }

  create(roomId, input = {}, { exposeSecret = true } = {}) {
    const room = this.resolveRoom(roomId);
    if (room.archivedAt) reject('room_archived', '已归档群聊不能创建 Webhook', 409);
    const name = cleanName(input.name);
    const mode = input.mode === undefined ? 'notify' : String(input.mode);
    if (!VALID_MODES.has(mode)) reject('invalid_webhook', 'Webhook 模式必须为 notify 或 event');
    const bot_id = this.resolveBotId(room, input.bot_id, mode);
    const push_apns = input.push_apns !== false;
    const enabled = input.enabled !== false;
    const instructions = cleanInstructions(input.instructions);
    const token = generateWebhookToken();
    const taken = new Set(this.allRecords().map(item => item.short_id).filter(Boolean));
    const short_id = generateShortId(taken);
    const nowIso = new Date().toISOString();
    const record = this.platform.store.save(webhookRecords, {
      id: randomUUID(),
      short_id,
      room_id: room.id,
      name,
      mode,
      bot_id,
      push_apns,
      enabled,
      instructions,
      token_hash: sha256Hex(token),
      token_preview: previewToken(token),
      revision: 1,
      created_at: nowIso,
      updated_at: nowIso,
      last_triggered_at: null,
      last_status: null,
      trigger_count: 0,
    });
    const view = this.sanitize(record);
    const exampleUrl = view.hub_url || `http://127.0.0.1:8787${view.ingest_path}`;
    const vaultId = `webhook_${view.short_id}`;
    this.platform.secrets?.remember?.(token);
    void this.syncVaultEntry(room, view, token);
    this.platform.emit('room', { id: room.id });
    this.platform.emit('webhooks', { room_id: room.id, action: 'create', id: record.id });
    const displayToken = exposeSecret ? token : `{{vault:${vaultId}.token}}`;
    return {
      webhook: {
        ...view,
        vault_id: vaultId,
        vault_placeholders: {
          url: `{{vault:${vaultId}.url}}`,
          token: `{{vault:${vaultId}.token}}`,
        },
      },
      ...(exposeSecret ? { token } : {}),
      short_id: view.short_id,
      hub_url: view.hub_url,
      short_path: view.short_path,
      ingest_path: view.ingest_path,
      vault_id: vaultId,
      vault_placeholders: {
        url: `{{vault:${vaultId}.url}}`,
        token: `{{vault:${vaultId}.token}}`,
      },
      curl_example: buildCurlExample({ url: exampleUrl, token: displayToken, mode }),
    };
  }

  update(roomId, webhookId, input = {}, { exposeSecret = true } = {}) {
    const room = this.resolveRoom(roomId);
    const existing = this.resolveWebhookInRoom(room, webhookId);
    const mode = input.mode !== undefined ? String(input.mode) : existing.mode;
    if (!VALID_MODES.has(mode)) reject('invalid_webhook', 'Webhook 模式必须为 notify 或 event');
    const name = input.name !== undefined ? cleanName(input.name) : existing.name;
    const bot_id = input.bot_id !== undefined || mode !== existing.mode
      ? this.resolveBotId(room, input.bot_id !== undefined ? input.bot_id : existing.bot_id, mode)
      : existing.bot_id;
    const push_apns = input.push_apns !== undefined ? Boolean(input.push_apns) : (existing.push_apns !== false);
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : (existing.enabled !== false);
    const instructions = input.instructions !== undefined ? cleanInstructions(input.instructions) : (existing.instructions || '');
    let rotatedToken = null;
    const tokenPatch = {};
    if (input.rotate === true) {
      rotatedToken = generateWebhookToken();
      tokenPatch.token_hash = sha256Hex(rotatedToken);
      tokenPatch.token_preview = previewToken(rotatedToken);
    }
    const saved = this.platform.store.save(webhookRecords, {
      id: existing.id,
      short_id: existing.short_id,
      name,
      mode,
      bot_id,
      push_apns,
      enabled,
      instructions,
      ...tokenPatch,
      revision: (existing.revision ?? 1) + 1,
      updated_at: new Date().toISOString(),
    });
    const view = this.sanitize(saved);
    const exampleUrl = view.hub_url || `http://127.0.0.1:8787${view.ingest_path}`;
    const vaultId = `webhook_${view.short_id}`;
    if (rotatedToken) {
      this.platform.secrets?.remember?.(rotatedToken);
      void this.syncVaultEntry(room, view, rotatedToken);
    } else {
      void this.syncVaultMetadataIfPresent(room, view);
    }
    this.platform.emit('room', { id: room.id });
    this.platform.emit('webhooks', { room_id: room.id, action: 'update', id: existing.id });
    const displayToken = exposeSecret ? rotatedToken : `{{vault:${vaultId}.token}}`;
    return {
      webhook: rotatedToken ? {
        ...view,
        vault_id: vaultId,
        vault_placeholders: {
          url: `{{vault:${vaultId}.url}}`,
          token: `{{vault:${vaultId}.token}}`,
        },
      } : view,
      ...(rotatedToken ? {
        ...(exposeSecret ? { token: rotatedToken } : {}),
        short_id: view.short_id,
        hub_url: view.hub_url,
        short_path: view.short_path,
        ingest_path: view.ingest_path,
        vault_id: vaultId,
        vault_placeholders: {
          url: `{{vault:${vaultId}.url}}`,
          token: `{{vault:${vaultId}.token}}`,
        },
        curl_example: buildCurlExample({ url: exampleUrl, token: displayToken, mode }),
      } : {}),
    };
  }

  remove(roomId, webhookId) {
    const room = this.resolveRoom(roomId);
    const existing = this.resolveWebhookInRoom(room, webhookId);
    this.platform.store.remove(webhookRecords, existing.id);
    for (const dedup of this.platform.store.list(webhookDedupRecords)) {
      if (dedup.webhook_id === existing.id) this.platform.store.remove(webhookDedupRecords, dedup.id);
    }
    for (const log of this.platform.store.list(webhookLogRecords)) {
      if (log.webhook_id === existing.id) this.platform.store.remove(webhookLogRecords, log.id);
    }
    void this.removeVaultEntry(existing.short_id);
    this.platform.emit('room', { id: room.id });
    this.platform.emit('webhooks', { room_id: room.id, action: 'delete', id: existing.id });
    return { id: existing.id, short_id: existing.short_id, deleted: true };
  }

  removeForRoom(roomId) {
    const items = this.allRecords().filter(item => item.room_id === roomId);
    if (!items.length) return;
    const ids = new Set(items.map(item => item.id));
    for (const item of items) {
      this.platform.store.remove(webhookRecords, item.id);
      void this.removeVaultEntry(item.short_id);
    }
    for (const dedup of this.platform.store.list(webhookDedupRecords)) {
      if (ids.has(dedup.webhook_id)) this.platform.store.remove(webhookDedupRecords, dedup.id);
    }
    for (const log of this.platform.store.list(webhookLogRecords)) {
      if (ids.has(log.webhook_id)) this.platform.store.remove(webhookLogRecords, log.id);
    }
    this.platform.emit('webhooks', { room_id: roomId, action: 'room_deleted' });
  }

  recordLog(webhook, entry) {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const saved = this.platform.store.save(webhookLogRecords, {
      id: `${nowMs}-${randomUUID().slice(0, 8)}`,
      webhook_id: webhook.id,
      room_id: webhook.room_id,
      at: nowIso,
      at_ms: nowMs,
      mode: webhook.mode,
      source: entry.source || 'local',
      status: entry.status || 'ok',
      http_status: entry.http_status || 200,
      ...(entry.error_code ? { error_code: entry.error_code } : {}),
      ...(entry.error_message ? { error_message: entry.error_message } : {}),
      ...(entry.idempotency_key ? { idempotency_key: entry.idempotency_key } : {}),
      ...(entry.queued_at ? { queued_at: entry.queued_at } : {}),
      preview: entry.preview || '',
      ...(entry.result ? { result: entry.result } : {}),
    });
    const logs = this.platform.store.list(webhookLogRecords)
      .filter(item => item.webhook_id === webhook.id)
      .sort((a, b) => (b.at_ms || 0) - (a.at_ms || 0));
    if (logs.length > MAX_LOGS_PER_WEBHOOK) {
      for (const stale of logs.slice(MAX_LOGS_PER_WEBHOOK)) {
        this.platform.store.remove(webhookLogRecords, stale.id);
      }
    }
    return saved;
  }

  listLogs(roomId, webhookId, { limit = MAX_LOGS_PER_WEBHOOK } = {}) {
    const room = this.resolveRoom(roomId);
    const existing = this.resolveWebhookInRoom(room, webhookId);
    const cap = Math.max(1, Math.min(50, Number.isSafeInteger(limit) ? limit : MAX_LOGS_PER_WEBHOOK));
    const items = this.platform.store.list(webhookLogRecords)
      .filter(item => item.webhook_id === existing.id)
      .sort((a, b) => (b.at_ms || 0) - (a.at_ms || 0))
      .slice(0, cap);
    return { webhook_id: existing.id, short_id: existing.short_id, items };
  }

  pruneOldDedup() {
    const cutoff = Date.now() - MAX_DEDUP_AGE_MS;
    for (const item of this.platform.store.list(webhookDedupRecords)) {
      if ((item.at_ms || 0) < cutoff) {
        this.platform.store.remove(webhookDedupRecords, item.id);
      }
    }
  }

  test(roomId, webhookId, customPayload = undefined) {
    const room = this.resolveRoom(roomId);
    const webhook = this.resolveWebhookInRoom(room, webhookId);
    const nowIso = new Date().toISOString();
    const payload = customPayload !== undefined && customPayload !== null
      ? (typeof customPayload === 'string' ? { text: customPayload } : customPayload)
      : webhook.mode === 'event'
        ? {
          test: true,
          source: 'summon-test',
          webhook: webhook.name,
          message: `这是来自入站钩子「${webhook.name}」的测试事件，请简短确认已收到即可。`,
          sent_at: nowIso,
        }
        : {
          title: `${webhook.name}（测试通知）`,
          body: '已连通 Summon Bot 入站钩子，此为测试消息。',
        };
    return this.ingest(webhook.id, '', payload, {
      hubVerified: true,
      source: 'test',
      idempotencyKey: null,
      allowDisabled: false,
    });
  }

  ingest(webhookIdOrShort, rawToken, payload, { idempotencyKey = null, hubVerified = false, source = 'local', queuedAt = null } = {}) {
    const webhook = this.findByIdOrShort(webhookIdOrShort);
    if (!webhook) reject('webhook_not_found', 'Webhook 不存在', 404);
    if (!hubVerified) {
      if (typeof rawToken !== 'string' || !rawToken.trim() || !constantEqualHex(sha256Hex(rawToken.trim()), webhook.token_hash)) {
        reject('unauthorized', 'Webhook Token 无效', 401);
      }
    }
    const preview = previewPayload(payload);
    const rawIdem = idempotencyKey || (typeof payload?.idempotency_key === 'string' ? payload.idempotency_key : null);
    const cleanIdem = typeof rawIdem === 'string' && rawIdem.trim()
      ? rawIdem.trim().slice(0, 160)
      : null;
    const cleanQueuedAt = typeof queuedAt === 'string' && queuedAt.trim() ? queuedAt.trim().slice(0, 64) : null;

    const failAndLog = (code, message, status) => {
      this.recordLog(webhook, {
        source,
        status: 'error',
        http_status: status,
        error_code: code,
        error_message: message,
        idempotency_key: cleanIdem,
        queued_at: cleanQueuedAt,
        preview,
      });
      this.platform.store.save(webhookRecords, { id: webhook.id, last_status: code });
      this.platform.emit('room', { id: webhook.room_id });
      reject(code, message, status);
    };

    if (webhook.enabled === false) {
      failAndLog('webhook_disabled', '该 Webhook 已停用', 403);
    }
    const room = this.platform.store.get('rooms', webhook.room_id);
    if (!room) failAndLog('room_not_found', '目标群聊不存在', 404);
    if (room.archivedAt) failAndLog('room_archived', '目标群聊已归档', 409);

    const ingest = () => this.ingestInRoom(webhook, room, payload, { cleanIdem, cleanQueuedAt, source, preview, failAndLog });
    const receipt = webhook.mode === 'event' ? this.platform.store.transaction(ingest) : ingest();
    if (!receipt) failAndLog('no_target_bot', '目标群内暂无可用 Bot 处理该事件', 409);
    if (!receipt.deduplicated) {
      try { this.platform.nerves?.onWebhookSignal?.(webhook, payload, receipt.event_id ? { id: receipt.event_id } : null); } catch {}
      try {
        if (webhook.mode === 'event') {
          const latestRoom = this.platform.store.get('rooms', room.id);
          if (latestRoom && !latestRoom.archivedAt && latestRoom.shelved_at && latestRoom.shelf_policy !== 'quiet_background') {
            this.platform.store.save('rooms', {
              id: latestRoom.id,
              shelved_at: null,
              revision: (latestRoom.revision ?? 0) + 1,
            });
          }
          this.platform.attentionSurface?.recordRoomEvidence?.(room.id, {
            kind: 'external_event',
            evidenceId: receipt.event_id || `webhook:${webhook.id}:${Date.now()}`,
            energy: 0.85,
          });
        }
      } catch {}
      if (receipt.event_id) this.platform.runtime?.wake?.();
      this.platform.emit('room', { id: room.id });
    }
    return receipt;
  }

  ingestInRoom(webhook, room, payload, { cleanIdem, cleanQueuedAt, source, preview, failAndLog }) {
    const dedupId = cleanIdem ? JSON.stringify([webhook.id, cleanIdem]) : null;
    if (dedupId) {
      const existing = this.platform.store.get(webhookDedupRecords, dedupId);
      if (existing) {
        this.recordLog(webhook, {
          source,
          status: 'deduplicated',
          http_status: 200,
          idempotency_key: cleanIdem,
          queued_at: cleanQueuedAt,
          preview,
          result: existing.result || null,
        });
        return {
          ok: true,
          deduplicated: true,
          mode: webhook.mode,
          room_id: room.id,
          webhook_id: webhook.id,
          short_id: webhook.short_id,
          ...(existing.result || {}),
        };
      }
    }

    const nowIso = new Date().toISOString();
    const safePayload = redactData(payload);
    let result;

    if (webhook.mode === 'notify') {
      const text = formatNotifyPayload(safePayload);
      if (!text) failAndLog('invalid_payload', '通知内容不能为空', 400);
      let authorId = 'system';
      if (webhook.bot_id && room.members.includes(webhook.bot_id)) {
        const bot = this.platform.store.get('platform-bots', webhook.bot_id);
        if (bot && !bot.archivedAt) authorId = bot.id;
      }
      const isHubRoom = room.id === summonHubRoomId;
      const directCard = isHubRoom
        ? {
            kind: 'relay',
            title: webhook.name,
            summary: text,
            badge: '通知',
            source_room_id: room.id,
            source_room_name: webhook.name,
            source_key: `webhook:${webhook.id}`,
            status: 'open',
          }
        : undefined;
      const receipt = this.platform.room.send(
        room.id,
        { text, ...(directCard ? { card: directCard } : {}) },
        authorId,
        {
          skipDelivery: true,
          excludeFromContext: isHubRoom,
          webhookNotify: webhook.push_apns !== false,
          webhookName: webhook.name,
        },
      );
      if (!isHubRoom && !this.platform.nerves?.isQuietHours?.()) {
        const sev = String(safePayload?.severity || safePayload?.level || safePayload?.priority || '').trim().toLowerCase();
        const urgent = Boolean(
          safePayload?.urgent === true
          || ['critical', 'error', 'urgent', 'high', 'alert', 'fatal', 'p0', 'p1'].includes(sev),
        );
        const muted = this.platform.isSurfaceMuted?.([room.name, webhook.name], {
          urgent,
          sourceRoomId: room.id,
          sourceKey: `webhook:${webhook.id}`,
        });
        if (!muted) {
          try {
            this.platform.surfaceToSummon({
              kind: 'relay',
              title: webhook.name,
              summary: text,
              ...(urgent ? { badge: '告警', urgent: true } : {}),
              sourceRoomId: room.id,
              sourceRoomName: room.name,
              sourceMessageId: receipt.message.id,
              sourceKey: `webhook:${webhook.id}`,
              webhookNotify: false,
              respectPresence: true,
            });
          } catch {}
        }
      }
      result = { message_id: receipt.message.id, author_id: authorId };
    } else {
      const candidateIds = [webhook.bot_id, room.lead_bot_id, ...(room.members || []).filter(m => m !== 'user')].filter(Boolean);
      const targetBot = candidateIds
        .map(id => this.platform.store.get('platform-bots', id))
        .find(bot => bot && bot.enabled !== false && !bot.archivedAt && room.members.includes(bot.id));
      if (!targetBot) return null;
      const eventUid = randomUUID();
      const customHint = webhook.instructions ? `处理要求：${webhook.instructions}。` : '';
      const replayHint = cleanQueuedAt ? `（本事件原于 ${cleanQueuedAt} 抵达云端中枢，本机恢复在线后由中枢自动补推。）` : '';
      const event = this.platform.store.save('platform-events', {
        id: keyOf('external.event', webhook.id, eventUid),
        kind: 'event',
        type: 'external.event',
        author: { kind: 'platform', id: 'platform' },
        bot_id: targetBot.id,
        space: { kind: 'room', id: room.id },
        roomId: room.id,
        time: nowIso,
        webhook_id: webhook.id,
        webhook_short_id: webhook.short_id,
        webhook_name: webhook.name,
        source,
        ...(cleanQueuedAt ? { queued_at: cleanQueuedAt } : {}),
        ...(cleanIdem ? { idempotency_key: cleanIdem } : {}),
        payload: safePayload,
        guidance: `收到来自外部入站 Webhook「${webhook.name}」的结构化事件（本原始 JSON 仅私下投递给你，群内不可见）。${replayHint}${customHint}请结合你的长期记忆与上下文提炼重点，用自然简洁的人话通过 send 发到本群（不要原样粘贴 JSON，空字段直接略过绝不编造；若为无意义心跳或明显重复内容则保持静默）。若本群不是 Summon 主群，你发出的面向用户消息会在用户不在本群时自动上浮摘要卡到 Summon 主群（遵循用户「通知与上浮偏好」）；可在 send 时传 surface_to_summon 附 1 句更精炼的卡片摘要，或传 surface_to_summon: false 显式不上浮。`,
      });
      this.platform.deliveries.enqueue(
        targetBot.id,
        event,
        [{ id: keyOf('webhook', webhook.id), revision: webhook.revision || 1, kind: 'external_event' }],
        [],
      );
      result = { event_id: event.id, bot_id: targetBot.id };
    }

    this.platform.store.save(webhookRecords, {
      id: webhook.id,
      last_triggered_at: nowIso,
      last_status: 'ok',
      trigger_count: (webhook.trigger_count || 0) + 1,
    });
    this.recordLog(webhook, {
      source,
      status: 'ok',
      http_status: 200,
      idempotency_key: cleanIdem,
      queued_at: cleanQueuedAt,
      preview,
      result,
    });
    if (dedupId) {
      this.platform.store.save(webhookDedupRecords, {
        id: dedupId,
        webhook_id: webhook.id,
        room_id: room.id,
        at_ms: Date.now(),
        result,
      });
      if ((webhook.trigger_count || 0) % 25 === 0) this.pruneOldDedup();
    }

    return {
      ok: true,
      deduplicated: false,
      mode: webhook.mode,
      room_id: room.id,
      webhook_id: webhook.id,
      short_id: webhook.short_id,
      ...(cleanQueuedAt ? { queued_at: cleanQueuedAt } : {}),
      ...result,
    };
  }
}
