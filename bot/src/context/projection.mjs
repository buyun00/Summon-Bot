import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { botMaintenanceRoomId, defaultPublicDuty, eggbotRole, groupLeadRole, isBuiltinSystemRoom, summonHubRoomId } from '../../../capabilities/bot-management/roles.mjs';
import { mediaKindOf } from '../../../capabilities/shared/media-image.mjs';
import { getVisualShelfSummary } from '../../../capabilities/platform/visual-shelf.mjs';
import { repairTranscript } from './recovery.mjs';
import { runtimeFailure } from '../storage/runtime-records.mjs';

function formatHumanBytes(size) {
  const n = Number(size);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  return `${(n / (1024 * 1024)).toFixed(1)}MB`;
}

// Derived from earendil-works/pi v1.3.0 (MIT, Copyright (c) 2025 Mario Zechner).
const ESTIMATED_IMAGE_CHARS = 4800;
const ESTIMATED_IMAGE_TOKENS = 1200;
const OPAQUE_SIGNATURE_OVERHEAD_CHARS = 64;

function estimateTextAndImageContent(content) {
  if (typeof content === 'string') return { textChars: content.length, imageCount: 0 };
  let textChars = 0;
  let imageCount = 0;
  for (const block of content || []) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') textChars += block.text.length;
    else if (block.type === 'image') imageCount++;
  }
  return { textChars, imageCount };
}

function estimateTextAndImageContentChars(content) {
  const { textChars, imageCount } = estimateTextAndImageContent(content);
  return textChars + imageCount * ESTIMATED_IMAGE_CHARS;
}

function safeJsonLength(value) {
  if (value == null) return 0;
  if (typeof value === 'string') return value.length;
  try { return JSON.stringify(value).length; } catch { return 0; }
}

export function estimateTokens(message) {
  let textChars = 0;
  let imageCount = 0;
  switch (message?.role) {
    case 'system': {
      const contentStats = estimateTextAndImageContent(message.content);
      textChars = contentStats.textChars;
      imageCount = contentStats.imageCount;
      if (!textChars && message.sections) {
        for (const section of Object.values(message.sections)) if (typeof section === 'string') textChars += section.length;
      }
      if (!textChars && Array.isArray(message.systemSections)) {
        for (const section of message.systemSections) if (typeof section === 'string') textChars += section.length;
      }
      if (message.toolsAdded) textChars += safeJsonLength(message.toolsAdded);
      return Math.ceil(textChars / 3.5) + imageCount * ESTIMATED_IMAGE_TOKENS;
    }
    case 'user':
    case 'custom': {
      const stats = estimateTextAndImageContent(message.content);
      return Math.ceil((stats.textChars + 16) / 3.5) + stats.imageCount * ESTIMATED_IMAGE_TOKENS;
    }
    case 'toolResult': {
      // Count body text once; never double-count duplicated `details` or internal metadata.
      const stats = estimateTextAndImageContent(message.content);
      const toolMetaChars = (typeof message.toolName === 'string' ? message.toolName.length : 0)
        + (typeof message.toolCallId === 'string' ? message.toolCallId.length : 0)
        + 32;
      return Math.ceil((stats.textChars + toolMetaChars) / 3.5) + stats.imageCount * ESTIMATED_IMAGE_TOKENS;
    }
    case 'assistant': {
      let structChars = 16;
      for (const block of message.content || []) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string') {
          textChars += block.text.length;
        } else if (block.type === 'thinking') {
          if (typeof block.thinking === 'string') textChars += block.thinking.length;
          if (block.thinkingSignature || block.signature || block.encrypted_content) {
            structChars += OPAQUE_SIGNATURE_OVERHEAD_CHARS;
          }
        } else if (block.type === 'toolCall') {
          textChars += (typeof block.name === 'string' ? block.name.length : 0) + safeJsonLength(block.arguments);
          structChars += 28;
        } else if (block.type === 'image') {
          imageCount++;
        }
      }
      return Math.ceil((textChars + structChars) / 3.5) + imageCount * ESTIMATED_IMAGE_TOKENS;
    }
    case 'bashExecution':
      return Math.ceil(((message.command?.length || 0) + (message.output?.length || 0) + 24) / 3.5);
    case 'branchSummary':
    case 'compactionSummary':
      return Math.ceil(((message.summary?.length || 0) + 24) / 3.5);
  }
  return 0;
}

export const textMessage = (value, timestamp = Date.now()) => ({ role: 'user', timestamp,
  content: [{ type: 'text', text: JSON.stringify(value) }] });

export const contextTokens = (messages, calibrationRatio = 1) => {
  const ratio = Number.isFinite(calibrationRatio) && calibrationRatio >= 0.6 && calibrationRatio <= 2.5 ? calibrationRatio : 1;
  const raw = (messages || []).reduce((total, message) => total + estimateTokens(message), 0);
  return Math.ceil(raw * ratio);
};

export function isRoomMessageEvent(event, roomId) {
  return event?.type === 'message' && (event.space?.kind === 'room' || Boolean(event.roomId)) &&
    (!roomId || (event.space?.id ?? event.roomId) === roomId);
}

const chatTimeFormatter = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatChatTime(value) {
  const ms = typeof value === 'number' ? value : Date.parse(value || '');
  if (!Number.isFinite(ms)) return '';
  try { return chatTimeFormatter.format(new Date(ms)); } catch { return ''; }
}

export function normalizeRoomMessage(event) {
  const roomId = event.space?.id ?? event.roomId;
  const senderName = event.sender_name ?? event.senderName ?? null;
  return {
    id: event.id,
    kind: 'event',
    type: 'message',
    space: { kind: 'room', id: roomId },
    sequence: event.sequence,
    time: event.time ?? event.createdAt,
    author: event.author,
    ...(senderName ? { sender_name: senderName } : {}),
    text: event.text ?? event.content ?? '',
    ...(event.details ? { details: event.details } : {}),
    ...(event.internal_only || event.internalOnly ? { internal_only: true } : {}),
    attachments: event.attachments ?? [],
    references: event.references ?? [],
    mentions: event.mentions ?? [],
    reply_to: event.reply_to ?? event.replyTo ?? null,
    ...(event.task_id || event.taskId ? { task_id: event.task_id ?? event.taskId } : {}),
    ...(event.room_kickoff || event.roomKickoff ? { room_kickoff: true } : {}),
    ...(event.handoff_source_room_id || event.handoffSourceRoomId ? { handoff_source_room_id: event.handoff_source_room_id ?? event.handoffSourceRoomId } : {}),
    ...(event.prompt ? { prompt: event.prompt } : {}),
    ...(event.prompt_response || event.promptResponse ? { prompt_response: event.prompt_response ?? event.promptResponse } : {}),
    ...(event.prompt_answer || event.promptAnswer ? { prompt_answer: event.prompt_answer ?? event.promptAnswer } : {}),
    ...(event.card ? { card: event.card } : {}),
    ...(event.delegated_by || event.delegatedBy ? { delegated_by: event.delegated_by ?? event.delegatedBy } : {}),
  };
}

export function formatRoomMessage(event, displayName, { includeDetails = false } = {}) {
  const msg = normalizeRoomMessage(event);
  const timeStr = formatChatTime(msg.time);
  const userName = typeof displayName === 'string' && displayName.trim() ? displayName.trim() : '用户';
  const delegateLabel = msg.delegated_by
    ? (typeof msg.delegated_by === 'string'
      ? msg.delegated_by
      : (msg.delegated_by.label || msg.delegated_by.id || '代理'))
    : null;
  const speaker = msg.author?.kind === 'user'
    ? (delegateLabel ? `${userName} [代理: ${delegateLabel}]` : userName)
    : msg.author?.kind === 'platform'
      ? '系统'
      : msg.sender_name
        ? `${msg.sender_name} (${msg.author?.id || 'bot'})`
        : (msg.author?.id || '成员');
  const msgHandle = Number.isSafeInteger(msg.sequence) ? `#${msg.sequence}` : `msg:${String(msg.id || '').slice(0, 8)}`;
  const header = `${timeStr ? `[${timeStr}] ` : ''}${speaker} [${msgHandle}]`;
  const meta = [];
  if (msg.reply_to) {
    const replyId = typeof msg.reply_to === 'string' ? msg.reply_to : msg.reply_to?.id;
    const replySeq = typeof msg.reply_to === 'object' && Number.isSafeInteger(msg.reply_to?.sequence) ? msg.reply_to.sequence : null;
    if (replySeq != null) meta.push(`回复: #${replySeq}`);
    else if (replyId) meta.push(`回复: ${String(replyId).slice(0, 8)}`);
  }
  if (msg.task_id) {
    meta.push(`任务: ${String(msg.task_id).slice(0, 8)}`);
  }
  if (msg.room_kickoff) {
    meta.push(msg.handoff_source_room_id ? `建群开场交接，来自群: ${msg.handoff_source_room_id}` : '建群开场交接');
  }
  if (msg.mentions?.length) {
    const targets = msg.mentions.map(item => (typeof item === 'string' ? item : item?.id)).filter(Boolean);
    if (targets.length) meta.push(`提及: ${targets.join(', ')}`);
  }
  if (msg.attachments?.length) {
    const files = msg.attachments.map(file => {
      if (typeof file === 'string') return `file:${file}`;
      const label = file.name || file.id;
      const mime = file.mimeType || '';
      const sizeStr = formatHumanBytes(file.size);
      const info = [mime, sizeStr].filter(Boolean).join(', ');
      const kind = mediaKindOf(mime, label);
      const isNonImageMedia = kind === 'video' || kind === 'audio' || mime === 'application/pdf';
      const suffix = isNonImageMedia
        ? `file:${file.id}，需经 open_session resource_refs 交由支持该模态的工作引擎读取`
        : `file:${file.id}`;
      return info ? `${label} [${info}] (${suffix})` : `${label} (${suffix})`;
    });
    meta.push(`附件: ${files.join(', ')}`);
  }
  if (msg.references?.length) {
    const refs = msg.references.map(item => (item?.kind === 'workspace_file'
      ? `${item.workspace_id}:${item.path}`
      : `${item?.kind || 'ref'}:${item?.id || ''}`));
    meta.push(`引用: ${refs.join(', ')}`);
  }
  if (msg.prompt) {
    const pKind = msg.prompt.kind || 'question';
    const pHead = [msg.prompt.title, msg.prompt.description].filter(Boolean).join(' — ');
    const qParts = (msg.prompt.questions || []).map(q => {
      const opts = (q.options || []).map(o => o.label).filter(Boolean);
      return opts.length ? `${q.label} [${opts.join(' / ')}]` : q.label;
    }).filter(Boolean);
    meta.push(`交互卡片(${pKind}): ${[pHead, ...qParts].filter(Boolean).join(' | ')}`);
  }
  if (msg.prompt_response) {
    const pr = msg.prompt_response;
    const summary = pr.skipped
      ? '已跳过'
      : (pr.answers || []).map(ans => {
          const vals = [...(ans.selected_labels || []), ...(ans.custom_text ? [ans.custom_text] : [])];
          return `${ans.label || ans.question_id}=${vals.join(' / ') || (ans.redacted ? '[隐私已安全提交]' : '—')}`;
        }).join('; ');
    meta.push(`卡片作答(针对 msg:${pr.prompt_message_id}): ${summary}`);
  }
  if (msg.card) {
    const c = msg.card;
    const cKind = c.kind === 'relay' ? '跨群/外部通知卡' : c.kind === 'reminder' ? '定时提醒卡' : c.kind === 'idea' ? '团队建议卡' : '事件卡片';
    const cParts = [
      c.source_room_name ? `来源群: ${c.source_room_name}${c.source_room_id ? ` (${c.source_room_id})` : ''}` : null,
      c.title ? `标题: ${c.title}` : null,
      c.suggested_action ? `建议动作: ${c.suggested_action}` : null,
      c.status_label ? `状态: ${c.status_label}` : null,
    ].filter(Boolean);
    meta.push(`${cKind}${cParts.length ? `(${cParts.join(' | ')})` : ''}`);
  }
  const lines = [header];
  if (meta.length) lines.push(`(${meta.join(' | ')})`);
  if (msg.text) lines.push(msg.text);
  if (msg.details) {
    if (includeDetails) {
      lines.push(msg.text ? `[技术明细]\n${msg.details}` : `[内部交接明细（仅团队可见，前台不显示给用户）]\n${msg.details}`);
    } else {
      lines.push(msg.text ? `[含技术明细，按需 summon_read(msg:${msg.id})]` : `[内部交接，按需 summon_read(msg:${msg.id})]`);
    }
  }
  return lines.join('\n');
}

export function roomChatMessage(event, displayName, options = {}) {
  const ts = Date.parse(event.time ?? event.createdAt ?? '') || Date.now();
  return {
    role: 'user',
    timestamp: ts,
    content: [{ type: 'text', text: formatRoomMessage(event, displayName, options) }],
  };
}

function collectRoomInputDetails(events, roomMembers, store, roomId, { platform = null, actor = null, conversation = null } = {}) {
  const memberNameById = new Map(roomMembers.map(member => [member.id, member.name]));
  const resolvedMentions = {};
  const fallbackRequests = {};
  const incomingDetails = [];
  const visualShelfHints = [];
  const seenVisualKeys = new Set();
  for (const event of events) {
    if (event.mentions?.length) {
      resolvedMentions[event.id] = event.mentions.map(id => ({ id, name: memberNameById.get(id) || id }));
    }
    if (event.fallback_reason || event.fallback_guidance) {
      fallbackRequests[event.id] = {
        ...(event.fallback_reason ? { reason: event.fallback_reason } : {}),
        ...(event.fallback_guidance ? { guidance: event.fallback_guidance } : {}),
      };
    }
    const rawDetails = typeof event.details === 'string' && event.details.trim()
      ? event.details
      : (store.get('messages', event.id)?.details || '');
    if (typeof rawDetails === 'string' && rawDetails.trim()) {
      incomingDetails.push({
        message_id: event.id,
        sender: event.sender_name || memberNameById.get(event.author?.id) || event.author?.id || '成员',
        ...(event.internal_only ? { internal_only: true } : {}),
        ...(event.task_id ? { task_id: event.task_id } : {}),
        details: rawDetails.trim(),
      });
    }
    for (const att of (event.attachments || [])) {
      if (!att || typeof att !== 'object' || !att.id) continue;
      if (mediaKindOf(att.mimeType, att.name) !== 'image') continue;
      const key = `file:${att.id}`;
      if (seenVisualKeys.has(key)) continue;
      seenVisualKeys.add(key);
      const readCtx = actor ? { actor, ...(conversation ? { conversation } : {}) } : null;
      const canReadRef = (platform?.canReadReference && readCtx)
        ? ref => {
            if (!ref || typeof ref !== 'object') return false;
            try { return Boolean(platform.canReadReference(ref, readCtx)); } catch { return false; }
          }
        : ref => Boolean(ref?.kind === 'file' && ref.id === att.id);
      const canReadRoom = rid => {
        if (!rid || rid === roomId) return true;
        if (platform?.canReadRoomHistory && actor) {
          try { return Boolean(platform.canReadRoomHistory(actor, { kind: 'room', id: rid })); } catch { return false; }
        }
        const r = store.get('rooms', rid);
        return Boolean(r && r.mode !== 'direct');
      };
      const notes = getVisualShelfSummary(store, { kind: 'file', id: att.id }, {
        currentRevision: att.revision ?? null,
        currentSize: Number.isFinite(att.size) ? att.size : null,
        limit: 1,
        roomId,
        canReadRef,
        canReadRoom,
      });
      const latest = notes.at(-1);
      if (latest) {
        visualShelfHints.push({
          ref: { kind: 'file', id: att.id },
          name: att.name || att.id,
          inspection_id: latest.inspection_id,
          inspected_at: latest.inspected_at,
          inspector: latest.inspector,
          use: latest.use,
          ...(latest.total_inspections ? { total_inspections: latest.total_inspections } : { total_inspections: 1 }),
          ...(latest.file_modified_since_inspection != null ? { file_modified_since_inspection: latest.file_modified_since_inspection } : {}),
          read_hint: `调 summon_read({ ref: { kind: "file", id: "${att.id}" } }) 查看完整历史审图记录`,
        });
      }
    }
  }
  return { resolvedMentions, fallbackRequests, incomingDetails, visualShelfHints };
}

export function buildRoomMembers(roomRecord, userName, store) {
  return (roomRecord?.members || []).map(memberId => {
    if (memberId === 'user') return { id: 'user', name: userName };
    const memberBot = store.get('platform-bots', memberId);
    const publicDuty = defaultPublicDuty(memberBot);
    return {
      id: memberId,
      name: memberBot?.name || memberId,
      role: memberBot?.built_in_role?.id || 'default',
      ...(publicDuty ? { duty: publicDuty } : {}),
    };
  });
}

export function projectRoomInputs({ events, roomId, userName, store, boundary, viewRevision, platform = null, actor = null, conversation = null }) {
  const messageIds = events.map(event => event.id);
  const roomRecord = store.get('rooms', roomId);
  const roomMembers = buildRoomMembers(roomRecord, userName, store);
  const { resolvedMentions, fallbackRequests, incomingDetails, visualShelfHints } = collectRoomInputDetails(
    events, roomMembers, store, roomId, { platform, actor, conversation },
  );
  const isMaintenanceRoom = roomId === botMaintenanceRoomId;
  const hasSpecialistMember = roomMembers.some(member => member.id !== 'user' && member.role !== groupLeadRole && member.role !== eggbotRole);
  const publicMessageCount = (boundary.history?.length || 0) + (boundary.publicRoom?.tailMessages?.length || 0);
  const isHubOrigin = roomRecord?.origin_room?.id === summonHubRoomId;
  const isNewEmptyGroup = roomRecord?.mode === 'group'
    && roomRecord?.room_lifecycle !== 'focus'
    && !isBuiltinSystemRoom(roomId)
    && (!roomRecord?.origin_room || isHubOrigin)
    && !hasSpecialistMember
    && publicMessageCount <= 4;
  const hasRoomKickoff = events.some(event => Boolean(event.room_kickoff || event.roomKickoff));
  const pointer = {
    ...textMessage({
      type: 'current_room_inputs',
      room: roomId,
      ...(roomRecord?.name ? { room_name: roomRecord.name } : {}),
      ...(isMaintenanceRoom ? { is_maintenance_room: true } : {}),
      ...(isNewEmptyGroup ? { is_new_group: true } : {}),
      ...(hasRoomKickoff ? {
        room_kickoff: true,
        kickoff_guidance: '本轮消息是来源群建群时交办给本新群的开场任务；请直接在本新群上下文中承接并启动实际工作，不要误以为已处理或退回来源群。',
      } : {}),
      message_ids: messageIds,
      ...(Object.keys(resolvedMentions).length ? { mentions: resolvedMentions } : {}),
      ...(Object.keys(fallbackRequests).length ? { fallback: fallbackRequests } : {}),
      ...(boundary.observation ? { observation_since: boundary.observation.from } : {}),
    }),
    origin_event_ids: messageIds,
    room_input_pointer: true,
    view_revision: viewRevision,
  };
  if (!incomingDetails.length && !visualShelfHints.length) return [pointer];
  const out = [pointer];
  if (incomingDetails.length) {
    out.push({
      ...textMessage({ type: 'incoming_message_details', room: roomId, items: incomingDetails }),
      runtime_fact: true,
      view_revision: viewRevision,
    });
  }
  if (visualShelfHints.length) {
    out.push({
      ...textMessage({
        type: 'incoming_visual_shelf_hints',
        room: roomId,
        note: '本轮消息所附图片在外挂图板已有既有审图摘要（可先参考避免重复审同一原件；若需独立二审、视角不同或原图已更新，直接调 summon_inspect_visual，必要时传 independent:true）。',
        items: visualShelfHints,
      }),
      runtime_fact: true,
      view_revision: viewRevision,
    });
  }
  return out;
}

export function roomMessageInput(event) {
  const normalized = normalizeRoomMessage(event);
  return { type: 'room_message', event: normalized, ref: { kind: 'event', id: normalized.id } };
}

export function eventInput(event, current = true) {
  if (isRoomMessageEvent(event)) return roomMessageInput(event);
  return { type: current ? 'current_event' : 'historical_entry', event,
    ref: event.history_ref || { kind: 'event', id: event.id } };
}

function compactMiddleToolEntry(entry, maxTextChars = 1_600) {
  const msg = entry?.message;
  if (!msg || msg.role !== 'toolResult' || msg.isError) return entry;
  const rawText = msg.content?.[0]?.text;
  const detailsSize = msg.details ? JSON.stringify(msg.details).length : 0;
  if (typeof rawText !== 'string' || (rawText.length <= maxTextChars && detailsSize <= maxTextChars)) return entry;
  const preview = rawText.slice(0, Math.min(900, maxTextChars));
  const compactDetails = msg.details?.result_ref ? { result_ref: msg.details.result_ref } : undefined;
  const summary = JSON.stringify({
    compacted_middle_tool_log: true,
    tool: msg.toolName,
    preview,
    characters: rawText.length,
    ...(compactDetails ? compactDetails : {}),
  });
  const nextMsg = {
    ...msg,
    content: [{ type: 'text', text: summary }],
  };
  if (compactDetails) nextMsg.details = compactDetails;
  else delete nextMsg.details;
  return {
    ...entry,
    message: nextMsg,
  };
}

// A whole-entry cursor points past the named entry. A fragment cursor points
// inside its serialized message, so even a single large tool result is pageable.
export function transcriptPage(entries, cursor, limit, following = null, options = {}) {
  const maxChars = Number.isSafeInteger(options.maxChars) && options.maxChars >= 1024 ? options.maxChars : 65_536;
  const fragmentChars = Number.isSafeInteger(options.fragmentChars) && options.fragmentChars >= 1024
    ? Math.min(options.fragmentChars, maxChars)
    : Math.min(16_000, maxChars);
  const compactMiddleTools = Boolean(options.compactMiddleTools);
  let id = cursor, offset = 0;
  if (typeof cursor === 'string' && cursor.startsWith('fragment:')) {
    try { [id, offset] = JSON.parse(cursor.slice(9)); } catch { offset = -1; }
    if (!Number.isSafeInteger(offset) || offset <= 0) throw runtimeFailure('cursor_expired', 'Invalid transcript offset');
  }
  const position = cursor == null ? -1 : entries.findIndex(entry => entry.id === id);
  if (cursor != null && position === -1) throw runtimeFailure('cursor_expired', 'The transcript cursor is not available');
  let index = offset ? position : position + 1;
  const messages = [];
  let remaining = maxChars;
  while (index < entries.length && messages.length < limit) {
    const rawEntry = entries[index];
    let entry = rawEntry;
    let size = JSON.stringify(entry).length + 1;
    if (!offset && compactMiddleTools && size > remaining && entries.length > 1) {
      const compacted = compactMiddleToolEntry(rawEntry);
      if (compacted !== rawEntry) {
        entry = compacted;
        size = JSON.stringify(entry).length + 1;
      }
    }
    if (!offset && size <= remaining) {
      messages.push(entry);
      remaining -= size;
      index++;
      continue;
    }
    if (messages.length) break;
    const source = JSON.stringify(rawEntry.message);
    if (offset >= source.length) throw runtimeFailure('cursor_expired', 'The transcript entry has changed');
    let end = Math.min(source.length, offset + fragmentChars);
    if (end < source.length && /[\uD800-\uDBFF]/.test(source[end - 1])) end--;
    messages.push({ id: rawEntry.id, run_id: rawEntry.run_id, message_fragment: source.slice(offset, end),
      encoding: 'json', offset, total_characters: source.length });
    if (end < source.length) return { messages, next_cursor: 'fragment:' + JSON.stringify([rawEntry.id, end]) };
    index++;
    break;
  }
  return { messages, next_cursor: index < entries.length ? messages.at(-1)?.id : following };
}

export const DEFAULT_TOOL_OBSERVATION_LIMIT = 256_000;

let defaultToolSpillDir = null;

export function setToolSpillRoot(dataRoot) {
  if (typeof dataRoot === 'string' && dataRoot.trim()) {
    defaultToolSpillDir = join(dataRoot.trim(), 'capabilities', 'tool-spills');
  }
}

function countTextLines(text) {
  if (typeof text !== 'string' || !text.length) return 0;
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

export function toolObservationLimitFor(contextWindow) {
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) return DEFAULT_TOOL_OBSERVATION_LIMIT;
  return Math.max(DEFAULT_TOOL_OBSERVATION_LIMIT, Math.min(512_000, Math.floor(contextWindow * 0.6)));
}

export function toolObservation(callId, value, isError = false, limit = DEFAULT_TOOL_OBSERVATION_LIMIT, options = {}) {
  const raw = JSON.stringify(value ?? null);
  if (raw.length <= limit) return { content: [{ type: 'text', text: raw }], details: value, isError };

  const { kind, id, execution_ref, control } = value ?? {};
  const execution = (kind === 'session' || kind === 'conversation') && execution_ref?.kind === kind && execution_ref.id === id
    ? {
      kind, id, execution_ref, control: control && { state: control.state, stop_status: control.stop_status },
      control_version: value.control_version, input_revision: value.input_revision,
      can_submit: value.can_submit, can_stop: value.can_stop,
      can_steer: value.can_steer, can_continue: value.can_continue,
      ...(value.pending_requests?.length ? { pending_requests: value.pending_requests } : {}),
    } : undefined;
  if (execution && Array.isArray(value.messages) && (value.transcript_page || value.engine === 'pi' || kind === 'conversation') &&
      value.messages.every(item => typeof item?.run_id === 'string' && typeof item.id === 'string')) {
    const page = value.transcript_page ? { messages: value.messages, next_cursor: value.next_cursor } :
      transcriptPage(value.messages, null, value.messages.length, value.next_cursor);
    const details = { ...execution, status: value.status, ...page, result_ref: { kind: 'call', id: callId }, transcript_page: true };
    return { content: [{ type: 'text', text: JSON.stringify(details) }], details, isError };
  }

  // Spill oversized observation intact to a full readable file on disk instead of returning a lossy truncated preview!
  const spillDir = options?.spillDir || defaultToolSpillDir;
  let spilledFile = null;
  const totalLines = countTextLines(raw);
  if (spillDir) {
    try {
      mkdirSync(spillDir, { recursive: true });
      const safeId = String(callId || randomUUID()).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'tool';
      const uniq = randomUUID().slice(0, 8);
      const isPureContentObj = value && typeof value === 'object' && !Array.isArray(value)
        && typeof value.content === 'string' && Object.keys(value).length === 1;
      const ext = isPureContentObj ? 'txt' : 'json';
      const body = isPureContentObj ? value.content : JSON.stringify(value, null, 2);
      const target = join(spillDir, `${safeId}-${uniq}.${ext}`);
      writeFileSync(target, body, 'utf8');
      spilledFile = {
        path: target,
        total_chars: body.length,
        total_lines: countTextLines(body),
      };
    } catch {}
  }

  const fallbackCursor = value?.next_cursor ?? (kind === 'session' && value?.output !== undefined ? 'output:0' : null);
  const details = spilledFile
    ? {
        ...execution,
        spilled_to_file: true,
        output_file: spilledFile.path,
        total_chars: spilledFile.total_chars,
        total_lines: spilledFile.total_lines,
        ...(callId ? { result_ref: { kind: 'call', id: callId } } : {}),
        status: value?.status,
        target: value?.target,
        next_cursor: fallbackCursor,
        ref: value?.ref,
        wait_guidance: value?.wait_guidance,
        note: `工具完整返回共 ${spilledFile.total_chars} 字符 / ${spilledFile.total_lines} 行，超过单次内联窗口上限，已完整无截断落盘至 ${spilledFile.path}；请直接通过 read 或 exec 按需查阅完整内容。`,
      }
    : {
        ...execution,
        characters: raw.length,
        total_lines: totalLines,
        ...(callId ? { result_ref: { kind: 'call', id: callId } } : {}),
        status: value?.status,
        target: value?.target,
        next_cursor: fallbackCursor,
        ref: value?.ref,
        wait_guidance: value?.wait_guidance,
        note: '工具返回体量超过单次内联上限，请通过 result_ref / next_cursor 分页读取完整内容。',
      };
  return { content: [{ type: 'text', text: JSON.stringify(details) }], details, isError };
}

function isCorruptedOpaqueSignature(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  if (raw.includes('[redacted]')) return true;
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.encrypted_content === 'string' && parsed.encrypted_content.includes('[redacted]')) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function sanitizeAssistantThinkingSignatures(message) {
  if (message?.role !== 'assistant' || !Array.isArray(message.content)) return message;
  let changed = false;
  const content = message.content.map(part => {
    if (!part || part.type !== 'thinking') return part;
    const badThinkingSig = isCorruptedOpaqueSignature(part.thinkingSignature);
    const badSig = isCorruptedOpaqueSignature(part.signature);
    const badEnc = isCorruptedOpaqueSignature(part.encrypted_content);
    if (!badThinkingSig && !badSig && !badEnc) return part;
    changed = true;
    const cleaned = { ...part };
    if (badThinkingSig) delete cleaned.thinkingSignature;
    if (badSig) delete cleaned.signature;
    if (badEnc) delete cleaned.encrypted_content;
    return cleaned;
  });
  return changed ? { ...message, content } : message;
}

export function repairRun(messages, records) {
  const calls = new Map(records.map(record => [record.model_call_id, record]));
  const rejectedReads = new Set(messages.filter(message => message.role === 'toolResult' && message.toolName === 'read' &&
    message.details?.code === 'publication_target_required').map(message => message.toolCallId));
  const retained = messages.flatMap(message => {
    if (message.role === 'assistant' && message.transportFailure?.retryable && message.transportFailure.before_output) return [];
    if (message.role === 'system' || message.role === 'toolResult' && rejectedReads.has(message.toolCallId)) return [];
    const sanitized = sanitizeAssistantThinkingSignatures(message);
    if (sanitized.role !== 'assistant' || !sanitized.content.some(part => part.type === 'toolCall' && rejectedReads.has(part.id))) return [sanitized];
    const content = sanitized.content.filter(part => part.type !== 'toolCall' || !rejectedReads.has(part.id));
    return content.some(part => part.type !== 'thinking') ? [{ ...sanitized, content }] : [];
  });
  return repairTranscript(retained, (call, assistant) => {
    const record = calls.get(call.id);
    if (!record) return { role: 'toolResult', toolCallId: call.id, toolName: call.name,
      content: [{ type: 'text', text: JSON.stringify({ state: 'not_submitted' }) }], isError: true, timestamp: assistant.timestamp };
    const known = Object.hasOwn(record, 'result');
    const result = known ? record.result : { status: record.state, result_ref: { kind: 'call', id: record.id } };
    return { role: 'toolResult', toolCallId: call.id, toolName: call.name,
      ...toolObservation(record.id, result, !known || record.state === 'failed'), timestamp: assistant.timestamp };
  }).messages;
}
