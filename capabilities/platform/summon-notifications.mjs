import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { summonHubRoomId } from '../bot-management/roles.mjs';
import { botRecords } from '../bot-management/service.mjs';
import { reject } from './contract.mjs';

function registerDeliveries(cognitionStore, result, messageId, metas = [], bundledResults = null) {
  const {
    resolvedResultId, resolvedResultRev, sourceRoomId, taskId, goalRevision,
    title, roomLabel, cleanSummary, unverifiedItems,
  } = result;
  const isReturnDigest = typeof resolvedResultId === 'string' && (
    resolvedResultId.startsWith('digest:') || resolvedResultId === 'digest' || resolvedResultId.startsWith('return_digest:')
  );
  if (isReturnDigest || !metas.length) {
    if (!resolvedResultId) return;
    cognitionStore?.registerDeliveryResult?.({
      user_id: 'user',
      result_id: resolvedResultId,
      result_revision: resolvedResultRev,
      room_id: sourceRoomId || summonHubRoomId,
      task_id: taskId,
      goal_revision: goalRevision,
      title: title || roomLabel,
      summary: cleanSummary,
      unverified_items: unverifiedItems,
      ...(isReturnDigest && Array.isArray(bundledResults) && bundledResults.length ? { bundled_results: bundledResults } : {}),
      channel: 'summon_hub',
      message_id: messageId,
      status: 'delivered',
    });
    return;
  }
  for (const m of metas) {
    cognitionStore?.registerDeliveryResult?.({
      user_id: 'user',
      result_id: m.result_id,
      result_revision: m.result_revision || 1,
      room_id: sourceRoomId || summonHubRoomId,
      task_id: taskId,
      goal_revision: goalRevision,
      title: title || roomLabel,
      summary: cleanSummary,
      unverified_items: unverifiedItems,
      channel: 'summon_hub',
      message_id: messageId,
      status: 'delivered',
    });
  }
}

function foldRelay({ room, cognitionStore }, result, { foldKey, nowIso, sourceMessageId, botLabel, deliveryMeta, deliveryMetas }) {
  const { cleanSummary } = result;
  const latest = room.latestVisibleMessage(summonHubRoomId);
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
          ...(Array.isArray(latestCard.delivery_metas) && latestCard.delivery_metas.length ? { delivery_metas: latestCard.delivery_metas } : {}),
        }];
    const nextItems = [...prevItems, {
      summary: cleanSummary,
      at: nowIso,
      ...(sourceMessageId ? { source_message_id: sourceMessageId } : {}),
      ...(botLabel ? { source_bot_name: botLabel } : {}),
      ...(deliveryMeta ? { delivery_meta: deliveryMeta } : {}),
      ...(Array.isArray(deliveryMetas) && deliveryMetas.length > 1 ? { delivery_metas: deliveryMetas } : {}),
    }].slice(-10);
    const updated = room.updateMessageCard(latest.id, {
      summary: cleanSummary,
      ...(sourceMessageId ? { source_message_id: sourceMessageId } : {}),
      ...(botLabel ? { source_bot_name: botLabel } : {}),
      ...(deliveryMeta ? { delivery_meta: deliveryMeta } : {}),
      ...(Array.isArray(deliveryMetas) && deliveryMetas.length ? { delivery_metas: deliveryMetas } : {}),
      items: nextItems,
    }, { content: cleanSummary });
    registerDeliveries(cognitionStore, result, updated?.id || latest.id, deliveryMetas || []);
    return {
      surfaced: true,
      folded: true,
      message: updated,
      delivery_meta: deliveryMeta,
      ...(Array.isArray(deliveryMetas) && deliveryMetas.length ? { delivery_metas: deliveryMetas } : {}),
    };
  }
  return null;
}

function sendCard(room, {
  kind, title, cleanSummary, badge, urgent, sourceRoomId, roomLabel, sourceMessageId,
  sourceBotId, botLabel, foldKey, ideaId, suggestedAction, wakeupId, createdFromAt,
  deliveryMeta, deliveryMetas, webhookNotify, extraCard = null,
}) {
  const card = {
    ...(extraCard && typeof extraCard === 'object' ? extraCard : {}),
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
    ...(Array.isArray(deliveryMetas) && deliveryMetas.length > 1 ? { delivery_metas: deliveryMetas } : {}),
  };
  return room.send(summonHubRoomId, {
    text: cleanSummary,
    card,
    ...(deliveryMeta ? { delivery_meta: deliveryMeta } : {}),
    ...(Array.isArray(deliveryMetas) && deliveryMetas.length > 1 ? { delivery_metas: deliveryMetas } : {}),
  }, 'system', {
    skipDelivery: true,
    excludeFromContext: true,
    webhookNotify: Boolean(webhookNotify),
    senderName: title || roomLabel || botLabel || (kind === 'idea' ? 'Summon 建议' : kind === 'mandate' ? '常驻委托' : kind === 'reminder' ? '提醒' : '系统动态'),
  });
}

export function surfaceToSummon({ room, store, nerves, cognitionStore }, {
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
  deliveryMetas = null,
  bundledResults = null,
  card = null,
  noFold = false,
  allowHubSelf = false,
} = {}) {
  const cleanSummary = String(summary || '').replace(/\r\n/g, '\n').trim();
  if (!cleanSummary) return { surfaced: false, reason: 'empty_summary' };
  if (kind === 'relay' && sourceRoomId === summonHubRoomId && !allowHubSelf) {
    return { surfaced: false, reason: 'already_in_summon' };
  }
  if (kind === 'relay' && respectPresence && sourceRoomId && nerves?.isUserActivelyViewingRoom?.(sourceRoomId)) {
    return { surfaced: false, reason: 'user_viewing_source_room' };
  }
  const resolvedResultId = resultId || (sourceMessageId ? `msg:${sourceMessageId}` : (ideaId ? `idea:${ideaId}` : (taskId ? `task:${taskId}` : null)));
  const resolvedResultRev = Number.isSafeInteger(Number(resultRevision)) && Number(resultRevision) >= 1 ? Number(resultRevision) : 1;

  // Deduplicate EVERY delivery member independently (so if A was already delivered but B is brand new, B is STILL surfaced!).
  const rawMetas = Array.isArray(deliveryMetas) && deliveryMetas.length
    ? deliveryMetas
        .filter(m => m && typeof m.result_id === 'string' && m.result_id.trim())
        .map(m => ({
          result_id: m.result_id.trim(),
          result_revision: Number.isSafeInteger(Number(m.result_revision)) && Number(m.result_revision) >= 1 ? Number(m.result_revision) : 1,
        }))
    : (resolvedResultId ? [{ result_id: resolvedResultId, result_revision: resolvedResultRev }] : []);
  const dedupedMetas = [];
  const seenMetaKeys = new Set();
  for (const m of rawMetas) {
    const k = `${m.result_id}:v${m.result_revision}`;
    if (!seenMetaKeys.has(k)) {
      seenMetaKeys.add(k);
      dedupedMetas.push(m);
    }
  }
  const pendingMetas = dedupedMetas.filter(m => !cognitionStore?.hasDeliveredOrDisplayed?.({
    user_id: 'user',
    result_id: m.result_id,
    result_revision: m.result_revision,
    channel: 'summon_hub',
  }));
  if (dedupedMetas.length > 0 && pendingMetas.length === 0) {
    return {
      surfaced: false,
      reason: 'already_delivered_revision',
      result_id: dedupedMetas[0].result_id,
      result_revision: dedupedMetas[0].result_revision,
    };
  }
  const deliveryMeta = pendingMetas[0] || null;
  if (!store.get('rooms', summonHubRoomId)) {
    room.ensureSummonHubRoom();
  }
  const resolvedSourceRoom = sourceRoomId ? store.get('rooms', sourceRoomId) : null;
  const roomLabel = sourceRoomName || resolvedSourceRoom?.name || '';
  const botLabel = sourceBotName || (sourceBotId ? store.get(botRecords, sourceBotId)?.name : '') || '';
  const foldKey = sourceKey || (sourceRoomId ? `room:${sourceRoomId}` : null);
  const nowIso = new Date().toISOString();
  const result = {
    resolvedResultId: deliveryMeta?.result_id || resolvedResultId,
    resolvedResultRev: deliveryMeta?.result_revision || resolvedResultRev,
    sourceRoomId, taskId, goalRevision,
    title, roomLabel, cleanSummary, unverifiedItems,
  };

  // Fold consecutive non-urgent relay cards from the same source within 20 minutes, preserving per-item delivery_meta(s)!
  // Decision cards (noFold / card.no_fold / card.decision_id) MUST NEVER fold so user replies map unambiguously.
  const forbidFold = Boolean(noFold || card?.no_fold === true || card?.decision_id);
  if (kind === 'relay' && !urgent && !forbidFold && foldKey) {
    const folded = foldRelay({ room, cognitionStore }, result, {
      foldKey, nowIso, sourceMessageId, botLabel, deliveryMeta, deliveryMetas: pendingMetas,
    });
    if (folded) return folded;
  }
  const effectiveExtraCard = forbidFold
    ? { ...(card && typeof card === 'object' ? card : {}), no_fold: true }
    : card;
  const receipt = sendCard(room, {
    kind, title, cleanSummary, badge, urgent, sourceRoomId, roomLabel, sourceMessageId,
    sourceBotId, botLabel, foldKey, ideaId, suggestedAction, wakeupId, createdFromAt,
    deliveryMeta, deliveryMetas: pendingMetas, webhookNotify, extraCard: effectiveExtraCard,
  });
  registerDeliveries(cognitionStore, result, receipt.message?.id || null, pendingMetas, bundledResults);
  return {
    surfaced: true,
    folded: false,
    message: receipt.message,
    delivery_meta: deliveryMeta,
    ...(pendingMetas.length > 1 ? { delivery_metas: pendingMetas } : {}),
  };
}

export function updateHubDecisionCard({ room }, messageId, cardPatch = {}, summaryText = undefined) {
  if (!room?.updateMessageCard || !messageId) return null;
  const nextPatch = {
    ...(cardPatch && typeof cardPatch === 'object' ? cardPatch : {}),
    no_fold: true,
  };
  return room.updateMessageCard(messageId, nextPatch, summaryText);
}

function surfaceMuteRulesPath(dataRoot) {
  return join(resolve(dataRoot), 'config', 'surface-mute-rules.json');
}

function readStructuredMuteRules(dataRoot) {
  const file = surfaceMuteRulesPath(dataRoot);
  try {
    if (!existsSync(file)) return [];
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item === 'object' && typeof item.rule === 'string') : [];
  } catch {
    return [];
  }
}

function writeStructuredMuteRules(dataRoot, rules) {
  const file = surfaceMuteRulesPath(dataRoot);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(rules, null, 2) + '\n', 'utf8');
}

export function readSurfacePreferences(dataRoot) {
  return readStructuredMuteRules(dataRoot).map(item => item.rule);
}

export function isSurfaceMuted(dataRoot, labels = [], { urgent = false, sourceRoomId = null, sourceKey = null } = {}) {
  const cleanLabels = new Set(
    (Array.isArray(labels) ? labels : [labels])
      .map(v => String(v || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const rules = readStructuredMuteRules(dataRoot);
  if (!rules.length) return false;
  return rules.some(entry => {
    if (entry.action === 'allow') return false;
    if (urgent && entry.allow_urgent !== false) return false;
    // When a rule is scoped to a stable source_key or source_room_id, match strictly on that scope
    // so display names / Bot labels never bleed mute status across unrelated rooms or webhooks.
    if (entry.source_key) {
      return Boolean(sourceKey && entry.source_key === sourceKey);
    }
    if (entry.source_room_id) {
      return Boolean(sourceRoomId && entry.source_room_id === sourceRoomId);
    }
    if (Array.isArray(entry.labels) && entry.labels.length) {
      return entry.labels.some(l => cleanLabels.has(String(l || '').trim().toLowerCase()));
    }
    return false;
  });
}

export function addSurfacePreference(dataRoot, emit, rawRule, meta = {}) {
  const rule = String(rawRule || '').replace(/\s+/g, ' ').trim();
  if (!rule) reject('invalid_preference', '偏好内容不能为空');
  const rules = readStructuredMuteRules(dataRoot);
  if (rules.some(item => item.rule === rule)) {
    return { items: rules.map(item => item.rule), added: false };
  }
  const cleanLabels = [...new Set(
    (Array.isArray(meta.labels) ? meta.labels : [])
      .map(v => String(v || '').trim())
      .filter(Boolean),
  )];
  rules.push({
    rule,
    action: meta.action === 'allow' ? 'allow' : 'mute',
    allow_urgent: meta.allowUrgent !== false,
    ...(cleanLabels.length ? { labels: cleanLabels } : {}),
    ...(meta.sourceRoomId ? { source_room_id: String(meta.sourceRoomId) } : {}),
    ...(meta.sourceKey ? { source_key: String(meta.sourceKey) } : {}),
    created_at: new Date().toISOString(),
  });
  writeStructuredMuteRules(dataRoot, rules);
  emit('host_profile');
  return { items: rules.map(item => item.rule), added: true };
}

export function removeSurfacePreference(dataRoot, emit, rawRule) {
  const target = String(rawRule || '').trim();
  const rules = readStructuredMuteRules(dataRoot);
  if (!target) return { items: rules.map(item => item.rule), removed: false };
  const idx = rules.findIndex(item => item.rule === target);
  if (idx < 0) return { items: rules.map(item => item.rule), removed: false };
  rules.splice(idx, 1);
  writeStructuredMuteRules(dataRoot, rules);
  emit('host_profile');
  return { items: rules.map(item => item.rule), removed: true };
}
