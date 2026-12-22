import { render } from './commands.js';
import { esc, formatTime, icon } from './dom.js';
import { botAvatar, face, nameOf } from './identity.js';
import { richText } from './message-parts.js';
import { ui } from './state.js';
import { LIVE_EXEC_STATUSES, parseTimestampMs } from './work-state.js';

export function buildTimelineCtx(timeline) {
  const byId = new Map();
  const promptAnswers = new Map();
  const latestMentionByBot = new Map();
  const supersededBy = new Map();
  for (const item of timeline || []) {
    if (item?.id) byId.set(item.id, item);
    if (!item?._delivery && item?.supersedes) {
      supersededBy.set(item.supersedes, {
        messageId: item.id,
        senderId: item.senderId,
        senderName: item.senderName || nameOf(item.senderId),
        note: item.correctionNote || '',
      });
    }
  }
  // Follow chained corrections (A -> B -> C) so jumping to the newer version lands on the latest effective message.
  for (const [oldId, initial] of [...supersededBy.entries()]) {
    let cur = initial;
    const visited = new Set([oldId, cur.messageId]);
    while (supersededBy.has(cur.messageId)) {
      const next = supersededBy.get(cur.messageId);
      if (!next || visited.has(next.messageId)) break;
      visited.add(next.messageId);
      cur = next;
    }
    if (cur !== initial) supersededBy.set(oldId, cur);
  }
  for (const item of timeline || []) {
    if (!item?._delivery && item?.promptResponse?.prompt_message_id && (item.promptResponse.skipped || item.promptResponse.answers?.length)) {
      const pid = item.promptResponse.prompt_message_id;
      if (!promptAnswers.has(pid)) {
        promptAnswers.set(pid, {
          by: item.senderId,
          messageId: item.id,
          answeredAt: item.createdAt,
          ...(item.promptResponse.skipped ? { skipped: true } : {}),
          ...(item.promptResponse.secret_delivery ? { secret_delivery: item.promptResponse.secret_delivery } : {}),
          answers: item.promptResponse.answers || [],
        });
      }
    }
    if (!item?._delivery && Array.isArray(item?.mentions) && item.mentions.length) {
      for (const botId of item.mentions) {
        if (botId && botId !== 'user') latestMentionByBot.set(botId, item.id);
      }
    }
  }
  const activeBots = new Set([
    ...(ui.roomActivities || []).filter(a => a.phase && a.phase !== 'fast_read').map(a => a.bot_id),
    ...(ui.roomExecutions || []).filter(e => LIVE_EXEC_STATUSES.has(e.status)).map(e => e.execution_actor?.id || e.bot_id),
  ].filter(Boolean));
  return { byId, promptAnswers, latestMentionByBot, supersededBy, activeBots };
}

export function findPromptAnswer(message, timeline, ctx = null) {
  if (message.promptAnswer && (message.promptAnswer.skipped || message.promptAnswer.closed || message.promptAnswer.answers?.length)) return message.promptAnswer;
  if (ctx?.promptAnswers) return ctx.promptAnswers.get(message.id) || null;
  const reply = (timeline || []).find(item => !item._delivery && item.promptResponse?.prompt_message_id === message.id);
  if (reply?.promptResponse && (reply.promptResponse.skipped || reply.promptResponse.answers?.length)) {
    return { by: reply.senderId, messageId: reply.id, answeredAt: reply.createdAt,
      ...(reply.promptResponse.skipped ? { skipped: true } : {}),
      ...(reply.promptResponse.secret_delivery ? { secret_delivery: reply.promptResponse.secret_delivery } : {}),
      answers: reply.promptResponse.answers || [] };
  }
  return null;
}

const MESSAGE_ACK_DELAY_MS = 1000;
let ackRevealTimer = null;
let ackRevealTargetAt = 0;

function scheduleAckReveal(targetAt) {
  const delay = Math.max(20, targetAt - Date.now() + 20);
  if (ackRevealTimer && ackRevealTargetAt && ackRevealTargetAt <= targetAt + 10) return;
  if (ackRevealTimer) clearTimeout(ackRevealTimer);
  ackRevealTargetAt = targetAt;
  ackRevealTimer = setTimeout(() => {
    ackRevealTimer = null;
    ackRevealTargetAt = 0;
    if (ui.view === 'chat') render();
  }, delay);
}

export function resolveMessageAcks(message, timeline, ctx = null) {
  const candidates = [];
  const seen = new Set();
  for (const item of message.acks || []) {
    if (!item?.botId || seen.has(item.botId)) continue;
    seen.add(item.botId);
    candidates.push({ botId: item.botId, label: item.label || '收到', at: parseTimestampMs(item.at) });
  }
  const mentions = message.mentions || [];
  if (mentions.length && !message._delivery) {
    const activeBots = ctx?.activeBots || new Set([
      ...(ui.roomActivities || []).filter(a => a.phase && a.phase !== 'fast_read').map(a => a.bot_id),
      ...(ui.roomExecutions || []).filter(e => LIVE_EXEC_STATUSES.has(e.status)).map(e => e.execution_actor?.id || e.bot_id),
    ].filter(Boolean));
    for (const botId of mentions) {
      if (botId === 'user' || seen.has(botId) || !activeBots.has(botId)) continue;
      const isLatest = ctx?.latestMentionByBot
        ? ctx.latestMentionByBot.get(botId) === message.id
        : ([...timeline].reverse().find(m => !m._delivery && (m.mentions || []).includes(botId))?.id === message.id);
      if (isLatest) {
        seen.add(botId);
        candidates.push({ botId, label: '收到', at: 0 });
      }
    }
  }
  if (!candidates.length) return [];
  const nowMs = Date.now();
  const msgAt = parseTimestampMs(message.createdAt);
  const minRevealAt = msgAt > 0 ? msgAt + MESSAGE_ACK_DELAY_MS : 0;
  const visible = [];
  for (const item of candidates) {
    const revealAt = Math.max(minRevealAt, item.at || 0);
    if (revealAt > nowMs) {
      scheduleAckReveal(revealAt);
      continue;
    }
    const fresh = revealAt > 0 && (nowMs - revealAt) < 550;
    visible.push({ botId: item.botId, label: item.label, fresh });
  }
  return visible;
}

export function renderMessageAcks(message, timeline, ctx = null) {
  const acks = resolveMessageAcks(message, timeline, ctx);
  if (!acks.length) return '';
  return `<div class="message-acks" aria-label="快捷确认">${acks.map(ack => {
    const appearance = botAvatar(ack.botId);
    return `<span class="message-ack-pill ${ack.fresh ? 'is-fresh' : ''}" style="--ack-color:${esc(appearance.color || 'var(--ok)')}">
      <span class="message-ack-badge">${icon('check', 11)}<span>${esc(ack.label)}</span></span>
      <span class="message-ack-sep" aria-hidden="true"></span>
      ${face(appearance, 15, { static: true })}
      <span class="message-ack-name">${esc(nameOf(ack.botId))}</span>
    </span>`;
  }).join('')}</div>`;
}

export function isInternalOnlyMessage(message) {
  if (!message || typeof message !== 'object') return false;
  if (message.internalOnly === true || message.internal_only === true) return true;
  const content = String(message.content || '').trim();
  const details = String(message.details || '').trim();
  return !content && Boolean(details) && !(message.attachments?.length) && !message.prompt && !message.promptResponse;
}

export function renderTaskHandoffList(handoffs = []) {
  if (!handoffs.length) return '';
  return `<div class="task-handoff-items">${handoffs.map(item => {
    const senderId = item.sender_id || item.senderId;
    const senderLabel = item.sender_name || item.senderName || nameOf(senderId);
    const body = item.details || '';
    const timeStr = item.created_at || item.createdAt ? formatTime(item.created_at || item.createdAt) : '';
    return `<div class="task-handoff-item">
      <div class="task-handoff-head">
        <strong>${esc(senderLabel)}</strong>
        ${timeStr ? `<time>${esc(timeStr)}</time>` : ''}
      </div>
      <div class="task-handoff-body">${richText(body)}</div>
    </div>`;
  }).join('')}</div>`;
}
