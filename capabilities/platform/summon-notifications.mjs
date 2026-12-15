import { summonHubRoomId } from '../bot-management/roles.mjs';
import { readHostProfile, writeHostProfile } from '../memory/store.mjs';
import { botRecords } from '../bot-management/service.mjs';
import { reject } from './contract.mjs';

function registerDelivery(platform, result, messageId, bundledResults = null) {
  const {
    resolvedResultId, resolvedResultRev, sourceRoomId, taskId, goalRevision,
    title, roomLabel, cleanSummary, unverifiedItems,
  } = result;
  platform.cognitionStore?.registerDeliveryResult?.({
    user_id: 'user',
    result_id: resolvedResultId,
    result_revision: resolvedResultRev,
    room_id: sourceRoomId || summonHubRoomId,
    task_id: taskId,
    goal_revision: goalRevision,
    title: title || roomLabel,
    summary: cleanSummary,
    unverified_items: unverifiedItems,
    ...(Array.isArray(bundledResults) && bundledResults.length ? { bundled_results: bundledResults } : {}),
    channel: 'summon_hub',
    message_id: messageId,
    status: 'delivered',
  });
}

function foldRelay(platform, result, { foldKey, nowIso, sourceMessageId, botLabel, deliveryMeta }) {
  const { cleanSummary } = result;
  const latest = platform.room.latestVisibleMessage(summonHubRoomId);
  const latestCard = latest?.card;
  const ageMs = latest?.createdAt ? (Date.now() - Date.parse(latest.createdAt)) : Infinity;
  if (latestCard?.kind === 'relay' && latestCard.status === 'open' && !latestCard.urgent
      && (latestCard.source_key || (latestCard.source_room_id ? `room:${latestCard.source_room_id}` : null)) === foldKey
      && Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= 20 * 60_000) {
    const prevItems = Array.isArray(latestCard.items) && latestCard.items.length
      ? latestCard.items
      : [{
          summary: latestCard.summary || latest.content || '',
          at: latest.createdAt,
          ...(latestCard.source_message_id ? { source_message_id: latestCard.source_message_id } : {}),
          ...(latestCard.source_bot_name ? { source_bot_name: latestCard.source_bot_name } : {}),
          ...(latestCard.delivery_meta ? { delivery_meta: latestCard.delivery_meta } : {}),
        }];
    const nextItems = [...prevItems, {
      summary: cleanSummary,
      at: nowIso,
      ...(sourceMessageId ? { source_message_id: sourceMessageId } : {}),
      ...(botLabel ? { source_bot_name: botLabel } : {}),
      ...(deliveryMeta ? { delivery_meta: deliveryMeta } : {}),
    }].slice(-10);
    const updated = platform.room.updateMessageCard(latest.id, {
      summary: cleanSummary,
      ...(sourceMessageId ? { source_message_id: sourceMessageId } : {}),
      ...(botLabel ? { source_bot_name: botLabel } : {}),
      ...(deliveryMeta ? { delivery_meta: deliveryMeta } : {}),
      items: nextItems,
    }, { content: cleanSummary });
    if (result.resolvedResultId) registerDelivery(platform, result, updated?.id || latest.id);
    return { surfaced: true, folded: true, message: updated, delivery_meta: deliveryMeta };
  }
  return null;
}

function sendCard(platform, {
  kind, title, cleanSummary, badge, urgent, sourceRoomId, roomLabel, sourceMessageId,
  sourceBotId, botLabel, foldKey, ideaId, suggestedAction, wakeupId, createdFromAt,
  deliveryMeta, webhookNotify,
}) {
  const card = {
    kind,
    status: 'open',
    ...(title ? { title: String(title).trim().slice(0, 140) } : {}),
    summary: cleanSummary,
    ...(badge ? { badge: String(badge).trim().slice(0, 40) } : {}),
    ...(urgent ? { urgent: true } : {}),
    ...(sourceRoomId ? { source_room_id: sourceRoomId } : {}),
    ...(roomLabel ? { source_room_name: roomLabel } : {}),
    ...(sourceMessageId ? { source_message_id: sourceMessageId } : {}),
    ...(sourceBotId ? { source_bot_id: sourceBotId } : {}),
    ...(botLabel ? { source_bot_name: botLabel } : {}),
    ...(foldKey ? { source_key: foldKey } : {}),
    ...(ideaId ? { idea_id: ideaId } : {}),
    ...(suggestedAction ? { suggested_action: String(suggestedAction).trim().slice(0, 320) } : {}),
    ...(wakeupId ? { wakeup_id: wakeupId } : {}),
    ...(createdFromAt ? { created_from_at: createdFromAt } : {}),
    ...(deliveryMeta ? { delivery_meta: deliveryMeta } : {}),
  };
  return platform.room.send(summonHubRoomId, {
    text: cleanSummary,
    card,
    ...(deliveryMeta ? { delivery_meta: deliveryMeta } : {}),
  }, 'system', {
    skipDelivery: true,
    excludeFromContext: true,
    webhookNotify: Boolean(webhookNotify),
    senderName: title || roomLabel || botLabel || (kind === 'idea' ? 'EggBot 建议' : kind === 'reminder' ? '提醒' : '系统动态'),
  });
}

export function surfaceToSummon(platform, {
  kind = 'relay',
  title = '',
  summary = '',
  badge = '',
  urgent = false,
  sourceRoomId = null,
  sourceRoomName = null,
  sourceMessageId = null,
  sourceBotId = null,
  sourceBotName = null,
  sourceKey = null,
  ideaId = null,
  suggestedAction = null,
  wakeupId = null,
  createdFromAt = null,
  webhookNotify = false,
  respectPresence = true,
  resultId = null,
  resultRevision = 1,
  taskId = null,
  goalRevision = null,
  unverifiedItems = [],
  bundledResults = null,
} = {}) {
  const cleanSummary = String(summary || '').replace(/\r\n/g, '\n').trim().slice(0, 1200);
  if (!cleanSummary) return { surfaced: false, reason: 'empty_summary' };
  if (kind === 'relay' && sourceRoomId === summonHubRoomId) {
    return { surfaced: false, reason: 'already_in_summon' };
  }
  if (kind === 'relay' && respectPresence && sourceRoomId && platform.nerves?.isUserActivelyViewingRoom?.(sourceRoomId)) {
    return { surfaced: false, reason: 'user_viewing_source_room' };
  }
  const resolvedResultId = resultId || (sourceMessageId ? `msg:${sourceMessageId}` : (ideaId ? `idea:${ideaId}` : (taskId ? `task:${taskId}` : null)));
  const resolvedResultRev = Number.isSafeInteger(Number(resultRevision)) && Number(resultRevision) >= 1 ? Number(resultRevision) : 1;
  // Deduplicate across Summon Hub & return briefings by user + result_id + result_revision (Section 6.3 / R10 & R14)
  if (resolvedResultId && platform.cognitionStore?.hasDeliveredOrDisplayed?.({
    user_id: 'user',
    result_id: resolvedResultId,
    result_revision: resolvedResultRev,
    channel: 'summon_hub',
  })) {
    return { surfaced: false, reason: 'already_delivered_revision', result_id: resolvedResultId, result_revision: resolvedResultRev };
  }
  const deliveryMeta = resolvedResultId ? { result_id: resolvedResultId, result_revision: resolvedResultRev } : null;
  if (!platform.store.get('rooms', summonHubRoomId)) {
    platform.room.ensureSummonHubRoom();
  }
  const resolvedSourceRoom = sourceRoomId ? platform.store.get('rooms', sourceRoomId) : null;
  const roomLabel = sourceRoomName || resolvedSourceRoom?.name || '';
  const botLabel = sourceBotName || (sourceBotId ? platform.store.get(botRecords, sourceBotId)?.name : '') || '';
  const foldKey = sourceKey || (sourceRoomId ? `room:${sourceRoomId}` : null);
  const nowIso = new Date().toISOString();
  const result = {
    resolvedResultId, resolvedResultRev, sourceRoomId, taskId, goalRevision,
    title, roomLabel, cleanSummary, unverifiedItems,
  };

  // Fold consecutive non-urgent relay cards from the same source within 20 minutes, preserving per-item delivery_meta!
  if (kind === 'relay' && !urgent && foldKey) {
    const folded = foldRelay(platform, result, { foldKey, nowIso, sourceMessageId, botLabel, deliveryMeta });
    if (folded) return folded;
  }
  const receipt = sendCard(platform, {
    kind, title, cleanSummary, badge, urgent, sourceRoomId, roomLabel, sourceMessageId,
    sourceBotId, botLabel, foldKey, ideaId, suggestedAction, wakeupId, createdFromAt,
    deliveryMeta, webhookNotify,
  });
  if (resolvedResultId) registerDelivery(platform, result, receipt.message?.id || null, bundledResults);
  return { surfaced: true, folded: false, message: receipt.message, delivery_meta: deliveryMeta };
}

export function readSurfacePreferences(platform) {
  const { content } = readHostProfile(platform.dataRoot);
  if (!content) return [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const headingIdx = lines.findIndex(line => /^##\s*通知与上浮偏好\s*$/.test(line.trim()));
  if (headingIdx < 0) return [];
  const items = [];
  for (let i = headingIdx + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^##\s+/.test(trimmed)) break;
    const m = trimmed.match(/^[-*]\s+(.+)$/);
    if (m && m[1].trim()) items.push(m[1].trim());
  }
  return items;
}

export function isSurfaceMuted(platform, labels = [], { urgent = false } = {}) {
  const cleanLabels = (Array.isArray(labels) ? labels : [labels])
    .map(v => String(v || '').trim())
    .filter(Boolean);
  if (!cleanLabels.length) return false;
  const prefs = platform.readSurfacePreferences();
  if (!prefs.length) return false;
  return prefs.some(line => {
    if (!cleanLabels.some(label => line.includes(label))) return false;
    if (/(不再|不要|别|停止|静音|少推|减少)/u.test(line)) {
      if (urgent && /仅保留/u.test(line)) return false;
      return true;
    }
    return false;
  });
}

export function addSurfacePreference(platform, rawRule) {
  const rule = String(rawRule || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!rule) reject('invalid_preference', '偏好内容不能为空');
  const current = readHostProfile(platform.dataRoot).content || '';
  const existing = platform.readSurfacePreferences();
  if (existing.some(item => item === rule)) return { items: existing, added: false };
  const lines = current ? current.replace(/\r\n/g, '\n').split('\n') : [];
  const headingIdx = lines.findIndex(line => /^##\s*通知与上浮偏好\s*$/.test(line.trim()));
  if (headingIdx < 0) {
    const next = `${current.trim() ? `${current.trim()}\n\n` : ''}## 通知与上浮偏好\n- ${rule}`;
    writeHostProfile(platform.dataRoot, next);
  } else {
    let insertAt = headingIdx + 1;
    while (insertAt < lines.length && !/^##\s+/.test(lines[insertAt].trim())) insertAt++;
    while (insertAt > headingIdx + 1 && !lines[insertAt - 1].trim()) insertAt--;
    lines.splice(insertAt, 0, `- ${rule}`);
    writeHostProfile(platform.dataRoot, lines.join('\n'));
  }
  platform.emit('host_profile');
  return { items: platform.readSurfacePreferences(), added: true };
}

export function removeSurfacePreference(platform, rawRule) {
  const target = String(rawRule || '').trim();
  if (!target) return { items: platform.readSurfacePreferences(), removed: false };
  const current = readHostProfile(platform.dataRoot).content || '';
  if (!current) return { items: [], removed: false };
  const lines = current.replace(/\r\n/g, '\n').split('\n');
  const headingIdx = lines.findIndex(line => /^##\s*通知与上浮偏好\s*$/.test(line.trim()));
  if (headingIdx < 0) return { items: [], removed: false };
  let endIdx = headingIdx + 1;
  while (endIdx < lines.length && !/^##\s+/.test(lines[endIdx].trim())) endIdx++;
  let removed = false;
  const sectionLines = [];
  for (let i = headingIdx + 1; i < endIdx; i++) {
    const m = lines[i].trim().match(/^[-*]\s+(.+)$/);
    if (m && m[1].trim() === target && !removed) {
      removed = true;
      continue;
    }
    sectionLines.push(lines[i]);
  }
  if (!removed) return { items: platform.readSurfacePreferences(), removed: false };
  const hasRemainingBullets = sectionLines.some(line => /^[-*]\s+/.test(line.trim()));
  const nextLines = hasRemainingBullets
    ? [...lines.slice(0, headingIdx + 1), ...sectionLines, ...lines.slice(endIdx)]
    : [...lines.slice(0, headingIdx), ...lines.slice(endIdx)];
  writeHostProfile(platform.dataRoot, nextLines.join('\n').replace(/\n{3,}/g, '\n\n'));
  platform.emit('host_profile');
  return { items: platform.readSurfacePreferences(), removed: true };
}
