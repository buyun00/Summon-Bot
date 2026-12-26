import { fail } from '../shared/validation.mjs';
import { idOf, identity } from '../platform/contract.mjs';
import { isBuiltinSystemRoom, summonHubRoomId } from '../bot-management/roles.mjs';

export function list(value, label, maximum = 100) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maximum) fail(label + '格式无效');
  return value;
}

export function identifier(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 240) fail(label + '无效');
  return value;
}

export function references(value, label, kind) {
  return list(value, label).map(ref => {
    if (kind) return { kind, id: idOf(ref, kind) };
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) fail(label + '格式无效');
    const refKind = identifier(ref.kind, '引用类型');
    if (refKind === 'workspace_file') {
      const workspace_id = identifier(ref.workspace_id, '工作区 ID');
      const path = typeof ref.path === 'string' && ref.path.trim() && ref.path.length <= 500 && !/[\\:\p{Cc}]/u.test(ref.path) &&
        !ref.path.split('/').some(part => !part || part === '.' || part === '..')
        ? ref.path.trim()
        : fail('工作区文件路径无效');
      return { kind: 'workspace_file', workspace_id, path };
    }
    return { kind: refKind, id: identifier(ref.id, '引用 ID') };
  });
}

export function titleOf(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !value.trim() || value.length > 160) fail('会话名称须为 1 至 160 个字符');
  return value.trim();
}

export function normalizeRoomNameKey(name) {
  return String(name ?? '').trim().toLowerCase();
}

export const refKey = ref => ref?.kind === 'workspace_file'
  ? JSON.stringify([ref.kind, ref.workspace_id, ref.path])
  : JSON.stringify([ref?.kind, ref?.id]);
const VALID_CARD_KINDS = new Set(['relay', 'reminder', 'idea', 'mandate', 'focus_handoff', 'speed_advice']);
const VALID_CARD_STATUSES = new Set(['open', 'acked', 'adopted', 'dismissed', 'snoozed', 'confirmed', 'paused', 'revoked', 'kept_on', 'turned_off', 'withdrawn']);
export const VALID_INITIATIVE_POLICIES = new Set(['important_only', 'ambient', 'off']);
export const VALID_ROOM_PRESENTATIONS = new Set(['work', 'companion']);
export const VALID_ROOM_LIFECYCLES = new Set(['hub', 'focus', 'project']);
export const VALID_SHELF_POLICIES = new Set(['auto', 'pinned', 'quiet_background']);

export function defaultRoomLifecycle(roomId) {
  return roomId === summonHubRoomId ? 'hub' : 'project';
}

export function defaultShelfPolicy(roomId) {
  return isBuiltinSystemRoom(roomId) ? 'pinned' : 'auto';
}

export function normalizeDeliveryMeta(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const result_id = cleanCardText(raw.result_id, 200);
  if (!result_id) return undefined;
  const rev = Number(raw.result_revision);
  const result_revision = Number.isSafeInteger(rev) && rev >= 1 ? rev : 1;
  return { result_id, result_revision };
}

export function normalizeDelegatedBy(raw) {
  if (raw === undefined || raw === null || raw === false) return undefined;
  if (typeof raw === 'string') {
    const id = raw.trim().slice(0, 120);
    return id ? { kind: 'external_agent', id } : undefined;
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 120) : '';
    const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 120) : '';
    const kind = typeof raw.kind === 'string' && raw.kind.trim() ? raw.kind.trim().slice(0, 60) : 'external_agent';
    const scope = typeof raw.scope === 'string' ? raw.scope.trim().slice(0, 160) : '';
    if (!id && !label) return undefined;
    return {
      kind,
      id: id || label,
      ...(label ? { label } : {}),
      ...(scope ? { scope } : {}),
    };
  }
  return undefined;
}

export function defaultInitiativePolicy(roomId) {
  return roomId === summonHubRoomId ? 'ambient' : 'important_only';
}

export function defaultRoomPresentation(roomId) {
  return roomId === summonHubRoomId ? 'companion' : 'work';
}

export function migrateLegacyRoomPolicy(room) {
  const isHub = room.id === summonHubRoomId;
  const legacy = room.proactivity_tier;
  let initiative_policy = VALID_INITIATIVE_POLICIES.has(room.initiative_policy) ? room.initiative_policy : null;
  let room_presentation = VALID_ROOM_PRESENTATIONS.has(room.room_presentation) ? room.room_presentation : null;
  if (!initiative_policy) {
    if (legacy === 'engineering') initiative_policy = 'important_only';
    else if (legacy === 'companion') initiative_policy = 'ambient';
    else if (legacy === 'off') initiative_policy = 'off';
    else initiative_policy = defaultInitiativePolicy(room.id);
  }
  if (!room_presentation) {
    if (legacy === 'companion') room_presentation = 'companion';
    else if (legacy === 'engineering') room_presentation = 'work';
    else room_presentation = isHub ? 'companion' : 'work';
  }
  return { initiative_policy, room_presentation };
}

function cleanCardText(value, maxLen = 600) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

export function normalizeCard(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) fail('卡片格式无效');
  const kind = VALID_CARD_KINDS.has(raw.kind) ? raw.kind : fail('卡片类型无效');
  const status = VALID_CARD_STATUSES.has(raw.status) ? raw.status : 'open';
  const items = Array.isArray(raw.items)
    ? raw.items.slice(-10).map(item => {
        if (!item || typeof item !== 'object') return null;
        const summary = cleanCardText(item.summary, 400);
        if (!summary) return null;
        const itemDeliveryMeta = normalizeDeliveryMeta(item.delivery_meta);
        return {
          summary,
          ...(cleanCardText(item.at, 64) ? { at: cleanCardText(item.at, 64) } : {}),
          ...(cleanCardText(item.source_message_id, 200) ? { source_message_id: cleanCardText(item.source_message_id, 200) } : {}),
          ...(cleanCardText(item.source_bot_name, 80) ? { source_bot_name: cleanCardText(item.source_bot_name, 80) } : {}),
          ...(itemDeliveryMeta ? { delivery_meta: itemDeliveryMeta } : {}),
        };
      }).filter(Boolean)
    : undefined;
  const cardDeliveryMeta = normalizeDeliveryMeta(raw.delivery_meta);
  return {
    kind,
    status,
    ...(cleanCardText(raw.title, 140) ? { title: cleanCardText(raw.title, 140) } : {}),
    ...(cleanCardText(raw.summary, 1600) ? { summary: cleanCardText(raw.summary, 1600) } : {}),
    ...(cleanCardText(raw.badge, 40) ? { badge: cleanCardText(raw.badge, 40) } : {}),
    ...(raw.urgent === true ? { urgent: true } : {}),
    ...(raw.superseded === true ? { superseded: true } : {}),
    ...(cleanCardText(raw.source_room_id, 200) ? { source_room_id: cleanCardText(raw.source_room_id, 200) } : {}),
    ...(cleanCardText(raw.source_room_name, 120) ? { source_room_name: cleanCardText(raw.source_room_name, 120) } : {}),
    ...(cleanCardText(raw.source_message_id, 200) ? { source_message_id: cleanCardText(raw.source_message_id, 200) } : {}),
    ...(cleanCardText(raw.source_bot_id, 200) ? { source_bot_id: cleanCardText(raw.source_bot_id, 200) } : {}),
    ...(cleanCardText(raw.source_bot_name, 80) ? { source_bot_name: cleanCardText(raw.source_bot_name, 80) } : {}),
    ...(cleanCardText(raw.source_key, 200) ? { source_key: cleanCardText(raw.source_key, 200) } : {}),
    ...(cleanCardText(raw.idea_id, 200) ? { idea_id: cleanCardText(raw.idea_id, 200) } : {}),
    ...(cleanCardText(raw.mandate_id, 120) ? { mandate_id: cleanCardText(raw.mandate_id, 120) } : {}),
    ...(Number.isSafeInteger(Number(raw.mandate_version)) ? { mandate_version: Number(raw.mandate_version) } : {}),
    ...(kind === 'mandate' && raw.scope && typeof raw.scope === 'object' ? { scope: raw.scope } : {}),
    ...(kind === 'mandate' && Array.isArray(raw.allowed_actions) ? { allowed_actions: raw.allowed_actions.map(v => cleanCardText(String(v || ''), 80)).filter(Boolean) } : {}),
    ...(kind === 'mandate' && Array.isArray(raw.forbidden_actions) ? { forbidden_actions: raw.forbidden_actions.map(v => cleanCardText(String(v || ''), 80)).filter(Boolean) } : {}),
    ...(kind === 'mandate' && raw.resources && typeof raw.resources === 'object' ? { resources: raw.resources } : {}),
    ...(kind === 'mandate' && raw.frequency_limit && typeof raw.frequency_limit === 'object' ? { frequency_limit: raw.frequency_limit } : {}),
    ...(kind === 'mandate' && Number.isSafeInteger(Number(raw.duration_limit_minutes)) ? { duration_limit_minutes: Number(raw.duration_limit_minutes) } : {}),
    ...(kind === 'mandate' && cleanCardText(raw.delivery_target, 160) ? { delivery_target: cleanCardText(raw.delivery_target, 160) } : {}),
    ...(kind === 'mandate' && cleanCardText(raw.valid_until, 64) ? { valid_until: cleanCardText(raw.valid_until, 64) } : {}),
    ...(kind === 'mandate' && cleanCardText(raw.revocation_rule, 400) ? { revocation_rule: cleanCardText(raw.revocation_rule, 400) } : {}),
    ...(cleanCardText(raw.suggested_action, 320) ? { suggested_action: cleanCardText(raw.suggested_action, 320) } : {}),
    ...(cleanCardText(raw.wakeup_id, 200) ? { wakeup_id: cleanCardText(raw.wakeup_id, 200) } : {}),
    ...(cleanCardText(raw.created_from_at, 64) ? { created_from_at: cleanCardText(raw.created_from_at, 64) } : {}),
    ...(cleanCardText(raw.status_label, 80) ? { status_label: cleanCardText(raw.status_label, 80) } : {}),
    ...(cleanCardText(raw.acted_at, 64) ? { acted_at: cleanCardText(raw.acted_at, 64) } : {}),
    ...(cleanCardText(raw.target_room_id, 200) ? { target_room_id: cleanCardText(raw.target_room_id, 200) } : {}),
    ...(cleanCardText(raw.trigger_message_id, 200) ? { trigger_message_id: cleanCardText(raw.trigger_message_id, 200) } : {}),
    ...(cleanCardText(raw.trigger_created_at, 64) ? { trigger_created_at: cleanCardText(raw.trigger_created_at, 64) } : {}),
    ...(Array.isArray(raw.folded_message_ids) && raw.folded_message_ids.length
      ? {
          folded_message_ids: raw.folded_message_ids
            .map(id => cleanCardText(String(id || ''), 200))
            .filter(Boolean),
        }
      : {}),
    ...(cardDeliveryMeta ? { delivery_meta: cardDeliveryMeta } : {}),
    ...(cleanCardText(raw.speed_advice_id, 200) ? { speed_advice_id: cleanCardText(raw.speed_advice_id, 200) } : {}),
    ...(cleanCardText(raw.speed_setting_id, 240) ? { speed_setting_id: cleanCardText(raw.speed_setting_id, 240) } : {}),
    ...(Number.isSafeInteger(Number(raw.speed_revision)) ? { speed_revision: Number(raw.speed_revision) } : {}),
    ...(cleanCardText(raw.speed_tier, 40) ? { speed_tier: cleanCardText(raw.speed_tier, 40) } : {}),
    ...(cleanCardText(raw.speed_label, 80) ? { speed_label: cleanCardText(raw.speed_label, 80) } : {}),
    ...(cleanCardText(raw.speed_action_kind, 40) ? { speed_action_kind: cleanCardText(raw.speed_action_kind, 40) } : {}),
    ...(raw.private_to_user === true ? { private_to_user: true } : {}),
    ...(raw.no_fold === true ? { no_fold: true } : {}),
    ...(cleanCardText(raw.decision_id, 120) ? { decision_id: cleanCardText(raw.decision_id, 120) } : {}),
    ...(cleanCardText(raw.decision_kind, 48) ? { decision_kind: cleanCardText(raw.decision_kind, 48) } : {}),
    ...(cleanCardText(raw.supervisor_room_id, 200) ? { supervisor_room_id: cleanCardText(raw.supervisor_room_id, 200) } : {}),
    ...(cleanCardText(raw.task_id, 120) ? { task_id: cleanCardText(raw.task_id, 120) } : {}),
    ...(Number.isSafeInteger(Number(raw.goal_revision)) ? { goal_revision: Number(raw.goal_revision) } : {}),
    ...(cleanCardText(raw.policy_lease_key, 200) ? { policy_lease_key: cleanCardText(raw.policy_lease_key, 200) } : {}),
    ...(raw.revocable_policy === true ? { revocable_policy: true } : {}),
    ...(cleanCardText(raw.expires_at, 64) ? { expires_at: cleanCardText(raw.expires_at, 64) } : {}),
    ...(cleanCardText(raw.updated_status_note, 240) ? { updated_status_note: cleanCardText(raw.updated_status_note, 240) } : {}),
    ...(Array.isArray(raw.policy_options) && raw.policy_options.length
      ? {
          policy_options: raw.policy_options.slice(0, 6).map(opt => {
            if (!opt || typeof opt !== 'object') return null;
            const action = cleanCardText(opt.action, 64);
            const label = cleanCardText(opt.label, 80);
            if (!action || !label) return null;
            return {
              action,
              label,
              ...(opt.tone === 'primary' || opt.tone === 'danger' ? { tone: opt.tone } : {}),
            };
          }).filter(Boolean),
        }
      : {}),
    ...(items && items.length ? { items } : {}),
  };
}

export const directMembers = members => members.length === 2 && members.includes('user');
export const roomActivity = "(kind='messages' OR (kind='platform-events' AND json_extract(data,'$.type')='work.tool'))";
export const visibleToUserMessage = `(
  COALESCE(TRIM(json_extract(data,'$.content')), '') != ''
  OR COALESCE(TRIM(json_extract(data,'$.details')), '') = ''
  OR json_array_length(COALESCE(json_extract(data,'$.attachments'), '[]')) > 0
  OR json_extract(data,'$.prompt') IS NOT NULL
  OR json_extract(data,'$.promptResponse') IS NOT NULL
  OR json_extract(data,'$.card') IS NOT NULL
)`;
export function isInternalOnlyMessage(message) {
  if (!message || typeof message !== 'object') return false;
  const text = String(message.content ?? message.text ?? '').trim();
  const details = String(message.details ?? '').trim();
  if (text || !details) return false;
  if (Array.isArray(message.attachments) && message.attachments.length) return false;
  if (message.prompt || message.promptResponse || message.prompt_response || message.card) return false;
  return true;
}

const IMAGE_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
function inferImageMime(name) {
  if (typeof name !== 'string') return null;
  const match = name.trim().toLowerCase().match(/(\.[a-z0-9]+)$/);
  return match ? (IMAGE_MIME_BY_EXT[match[1]] || null) : null;
}
export function enrichAttachmentMedia(item) {
  if (!item || typeof item !== 'object') return item;
  const inferred = inferImageMime(item.name);
  const mimeType = item.mimeType || inferred || undefined;
  let previewUrl = item.previewUrl;
  if (!previewUrl && !item.unavailable && typeof item.url === 'string' && item.url.startsWith('/api/files/') && (mimeType?.startsWith('image/') || inferred)) {
    previewUrl = item.url + (item.url.includes('?') ? '&' : '?') + 'preview=1';
  }
  return {
    ...item,
    ...(mimeType ? { mimeType } : {}),
    ...(previewUrl ? { previewUrl } : {}),
  };
}

export function rowMessage(row, userName) {
  if (!row) return null;
  const message = JSON.parse(row.data);
  const { id, roomId, senderId, senderName, content, details, createdAt, clientId, replyTo, replyAuthorId, callId,
    forSessionId, originMessageId, taskId, awaitingReply, prompt, promptResponse, promptAnswer, card, excludeFromContext,
    roomKickoff, handoffSourceRoomId, detachedFromMessageId, foldedIntoRoomId,
    presentation, supersedes, correctionNote, directed, compact, canvasDesign, delegatedBy,
    delivery_meta, delivery_metas } = message;
  const author = message.author ?? message.source ?? identity(senderId);
  const resolvedSenderName = senderId === 'user'
    ? (typeof userName === 'string' && userName.trim() ? userName.trim() : '用户')
    : senderName;
  const normalizedDetails = typeof details === 'string' && details.trim() ? details.trim() : '';
  const internalOnly = isInternalOnlyMessage(message);
  return { id, ref: { kind: 'event', id }, kind: 'message', roomId, senderId, ...(resolvedSenderName ? { senderName: resolvedSenderName } : {}), content,
    ...(normalizedDetails ? { details: normalizedDetails } : {}),
    ...(internalOnly ? { internalOnly: true } : {}),
    ...(card ? { card } : {}),
    ...(delivery_meta ? { delivery_meta } : {}),
    ...(Array.isArray(delivery_metas) && delivery_metas.length ? { delivery_metas } : {}),
    ...(excludeFromContext ? { excludeFromContext: true } : {}),
    ...(roomKickoff ? { roomKickoff: true } : {}),
    ...(handoffSourceRoomId ? { handoffSourceRoomId } : {}),
    ...(detachedFromMessageId ? { detachedFromMessageId } : {}),
    ...(foldedIntoRoomId ? { foldedIntoRoomId } : {}),
    createdAt, sequence: row.sequence,
    author, space: { kind: 'room', id: roomId }, clientId, replyTo, replyAuthorId, callId,
    ...(forSessionId ? { forSessionId } : {}),
    ...(originMessageId ? { originMessageId } : {}),
    ...(taskId ? { taskId } : {}),
    ...(presentation ? { presentation } : {}),
    ...(supersedes ? { supersedes } : {}),
    ...(correctionNote ? { correctionNote } : {}),
    ...(directed ? { directed: true } : {}),
    ...(compact ? { compact: true } : {}),
    ...(canvasDesign ? { canvasDesign: true } : {}),
    ...(delegatedBy ? { delegatedBy } : {}),
    ...(awaitingReply ? { awaitingReply: true } : {}),
    ...(prompt ? { prompt } : {}),
    ...(promptResponse ? { promptResponse } : {}),
    ...(promptAnswer ? { promptAnswer } : {}),
    ...(Array.isArray(message.acks) && message.acks.length ? { acks: message.acks } : {}),
    attachments: (message.attachments ?? []).map(({ id: fileId, name, mimeType, size, revision, url, previewUrl, openUrl, unavailable }) =>
      enrichAttachmentMedia({ id: fileId, ref: { kind: 'file', id: fileId }, name, mimeType, size, ...(revision !== undefined ? { revision } : {}), url, previewUrl, openUrl, unavailable })),
    references: message.references ?? [], mentions: message.mentions ?? [] };
}

export function messageEvent(message) {
  const author = message.senderId === 'system' ? { kind: 'platform', id: 'platform' } : identity(message.senderId);
  return { id: message.id, type: 'message', kind: 'event', roomId: message.roomId, space: message.space,
    author, ...(message.senderName ? { sender_name: message.senderName } : {}), time: message.createdAt, sequence: message.sequence, text: message.content, content: message.content,
    ...(message.details ? { details: message.details } : {}),
    ...(message.internalOnly ? { internal_only: true } : {}),
    mentions: message.mentions, reply_to: message.replyTo, replyAuthorId: message.replyAuthorId,
    ...(message.forSessionId ? { for_session_id: message.forSessionId } : {}),
    ...(message.originMessageId ? { origin_message_id: message.originMessageId } : {}),
    ...(message.taskId ? { task_id: message.taskId } : {}),
    ...(message.presentation ? { presentation: message.presentation } : {}),
    ...(message.supersedes ? { supersedes: message.supersedes } : {}),
    ...(message.correctionNote ? { correction_note: message.correctionNote } : {}),
    ...(message.directed ? { directed: true } : {}),
    ...(message.compact ? { compact: true } : {}),
    ...(message.canvasDesign ? { canvas_design: true } : {}),
    ...(message.delegatedBy ? { delegated_by: message.delegatedBy } : {}),
    ...(message.awaitingReply ? { awaiting_reply: true } : {}),
    ...(message.roomKickoff ? { room_kickoff: true } : {}),
    ...(message.handoffSourceRoomId ? { handoff_source_room_id: message.handoffSourceRoomId } : {}),
    ...(message.detachedFromMessageId ? { detached_from_message_id: message.detachedFromMessageId } : {}),
    ...(message.foldedIntoRoomId ? { folded_into_room_id: message.foldedIntoRoomId } : {}),
    ...(message.card ? { card: message.card } : {}),
    ...(message.excludeFromContext ? { exclude_from_context: true } : {}),
    ...(message.prompt ? { prompt: message.prompt } : {}),
    ...(message.promptResponse ? { prompt_response: message.promptResponse } : {}),
    ...(message.promptAnswer ? { prompt_answer: message.promptAnswer } : {}),
    attachments: message.attachments, references: message.references, call_id: message.callId };
}
