import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { idOf, keyOf, reject } from './contract.mjs';

export const webhookRecords = 'room-webhooks';
export const webhookDedupRecords = 'room-webhook-dedup';

const VALID_MODES = new Set(['notify', 'event']);
const MAX_DEDUP_AGE_MS = 14 * 24 * 60 * 60 * 1000;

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

function formatNotifyPayload(payload) {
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

  sanitize(record) {
    if (!record) return null;
    return {
      id: record.id,
      room_id: record.room_id,
      name: record.name,
      mode: record.mode,
      bot_id: record.bot_id || null,
      push_apns: record.push_apns !== false,
      enabled: record.enabled !== false,
      instructions: record.instructions || '',
      token_preview: record.token_preview || 'whk_****',
      ingest_path: `/api/webhooks/${encodeURIComponent(record.id)}/ingest`,
      revision: record.revision ?? 1,
      created_at: record.created_at,
      updated_at: record.updated_at,
      last_triggered_at: record.last_triggered_at || null,
      trigger_count: record.trigger_count || 0,
    };
  }

  resolveRoom(roomId) {
    const id = idOf(roomId, 'room');
    const room = this.platform.store.get('rooms', id);
    if (!room) reject('room_not_found', '会话不存在', 404);
    return room;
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
    return this.platform.store.list(webhookRecords)
      .filter(item => item.room_id === room.id)
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .map(item => this.sanitize(item));
  }

  create(roomId, input = {}) {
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
    const nowIso = new Date().toISOString();
    const record = this.platform.store.save(webhookRecords, {
      id: randomUUID(),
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
      trigger_count: 0,
    });
    this.platform.emit('room', { id: room.id });
    return {
      webhook: this.sanitize(record),
      token,
      ingest_path: `/api/webhooks/${encodeURIComponent(record.id)}/ingest`,
    };
  }

  update(roomId, webhookId, input = {}) {
    const room = this.resolveRoom(roomId);
    const existing = this.platform.store.get(webhookRecords, webhookId);
    if (!existing || existing.room_id !== room.id) reject('webhook_not_found', 'Webhook 不存在', 404);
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
    this.platform.emit('room', { id: room.id });
    return {
      webhook: this.sanitize(saved),
      ...(rotatedToken ? { token: rotatedToken } : {}),
    };
  }

  remove(roomId, webhookId) {
    const room = this.resolveRoom(roomId);
    const existing = this.platform.store.get(webhookRecords, webhookId);
    if (!existing || existing.room_id !== room.id) reject('webhook_not_found', 'Webhook 不存在', 404);
    this.platform.store.remove(webhookRecords, existing.id);
    for (const dedup of this.platform.store.list(webhookDedupRecords)) {
      if (dedup.webhook_id === existing.id) this.platform.store.remove(webhookDedupRecords, dedup.id);
    }
    this.platform.emit('room', { id: room.id });
    return { id: existing.id, deleted: true };
  }

  removeForRoom(roomId) {
    const items = this.platform.store.list(webhookRecords).filter(item => item.room_id === roomId);
    if (!items.length) return;
    const ids = new Set(items.map(item => item.id));
    for (const item of items) this.platform.store.remove(webhookRecords, item.id);
    for (const dedup of this.platform.store.list(webhookDedupRecords)) {
      if (ids.has(dedup.webhook_id)) this.platform.store.remove(webhookDedupRecords, dedup.id);
    }
  }

  pruneOldDedup() {
    const cutoff = Date.now() - MAX_DEDUP_AGE_MS;
    for (const item of this.platform.store.list(webhookDedupRecords)) {
      if ((item.at_ms || 0) < cutoff) {
        this.platform.store.remove(webhookDedupRecords, item.id);
      }
    }
  }

  ingest(webhookId, rawToken, payload, { idempotencyKey = null } = {}) {
    if (typeof webhookId !== 'string' || !webhookId.trim()) {
      reject('webhook_not_found', 'Webhook 不存在', 404);
    }
    const webhook = this.platform.store.get(webhookRecords, webhookId.trim());
    if (!webhook) reject('webhook_not_found', 'Webhook 不存在', 404);
    if (typeof rawToken !== 'string' || !rawToken.trim() || !constantEqualHex(sha256Hex(rawToken.trim()), webhook.token_hash)) {
      reject('unauthorized', 'Webhook Token 无效', 401);
    }
    if (webhook.enabled === false) {
      reject('webhook_disabled', '该 Webhook 已停用', 403);
    }
    const room = this.platform.store.get('rooms', webhook.room_id);
    if (!room) reject('room_not_found', '目标群聊不存在', 404);
    if (room.archivedAt) reject('room_archived', '目标群聊已归档', 409);

    const rawIdem = idempotencyKey || (typeof payload?.idempotency_key === 'string' ? payload.idempotency_key : null);
    const cleanIdem = typeof rawIdem === 'string' && rawIdem.trim()
      ? rawIdem.trim().slice(0, 160)
      : null;
    const dedupId = cleanIdem ? JSON.stringify([webhook.id, cleanIdem]) : null;
    if (dedupId) {
      const existing = this.platform.store.get(webhookDedupRecords, dedupId);
      if (existing) {
        return {
          ok: true,
          deduplicated: true,
          mode: webhook.mode,
          room_id: room.id,
          ...(existing.result || {}),
        };
      }
    }

    const nowIso = new Date().toISOString();
    let result;

    if (webhook.mode === 'notify') {
      const text = formatNotifyPayload(payload);
      if (!text) reject('invalid_payload', '通知内容不能为空', 400);
      let authorId = 'system';
      if (webhook.bot_id && room.members.includes(webhook.bot_id)) {
        const bot = this.platform.store.get('platform-bots', webhook.bot_id);
        if (bot && !bot.archivedAt) authorId = bot.id;
      }
      const receipt = this.platform.room.send(
        room.id,
        { text },
        authorId,
        {
          skipDelivery: true,
          webhookNotify: webhook.push_apns !== false,
          webhookName: webhook.name,
        },
      );
      result = { message_id: receipt.message.id, author_id: authorId };
    } else {
      const candidateIds = [webhook.bot_id, room.lead_bot_id, ...(room.members || []).filter(m => m !== 'user')].filter(Boolean);
      const targetBot = candidateIds
        .map(id => this.platform.store.get('platform-bots', id))
        .find(bot => bot && bot.enabled !== false && !bot.archivedAt && room.members.includes(bot.id));
      if (!targetBot) {
        reject('no_target_bot', '目标群内暂无可用 Bot 处理该事件', 409);
      }
      const eventUid = randomUUID();
      const customHint = webhook.instructions ? `处理要求：${webhook.instructions}。` : '';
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
        webhook_name: webhook.name,
        ...(cleanIdem ? { idempotency_key: cleanIdem } : {}),
        payload,
        guidance: `收到来自外部入站 Webhook「${webhook.name}」的结构化事件（本原始 JSON 仅私下投递给你，群内不可见）。${customHint}请结合你的长期记忆与上下文提炼重点，用自然简洁的人话通过 send 发到本群（不要原样粘贴 JSON，空字段直接略过绝不编造；若为无意义心跳或明显重复内容则保持静默）。`,
      });
      this.platform.deliveries.enqueue(
        targetBot.id,
        event,
        [{ id: keyOf('webhook', webhook.id), revision: webhook.revision || 1, kind: 'external_event' }],
        [],
      );
      this.platform.runtime?.wake?.();
      result = { event_id: event.id, bot_id: targetBot.id };
    }

    this.platform.store.save(webhookRecords, {
      id: webhook.id,
      last_triggered_at: nowIso,
      trigger_count: (webhook.trigger_count || 0) + 1,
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
      ...result,
    };
  }
}
