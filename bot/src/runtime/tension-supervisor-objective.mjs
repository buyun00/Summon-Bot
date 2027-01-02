import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toToolDeclaration } from '@earendil-works/pi-ai';
import { groupLeadRole, summonHubRoomId } from '../../../capabilities/bot-management/roles.mjs';
import { isFormalProjectLead, isInternalOnlyMessage, visibleToUserMessage } from '../../../capabilities/chatroom/message-data.mjs';
import { textMessage, toolObservation } from '../context/projection.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { extractJsonObject } from './fast-read-decision.mjs';

const MAX_INLINE_TEXT_CHARS = 12_000;
const MAX_INLINE_ATT_CHARS = 4_000;
const MAX_TOTAL_INLINE_ATT_CHARS = 12_000;
const MAX_INLINE_USER_BUNDLE_CHARS = 32_000;
const MAX_INLINE_EVIDENCE_CHARS = 28_000;
const VALID_DIRECTION_VERDICTS = new Set(['ok', 'wait', 'correct']);

export const USER_OBJECTIVE_SYSTEM_PROMPT = [
  '你是独立的用户目标提取器，只看本群用户原话、用户所答问题与选项、用户附件以及明确指向本群的主群用户批示。',
  '你不接触团队任务、进度、自定验收标准、旧监制意见或通用工作区，只如实还原用户判断成败的依据。',
  '',
  '## 提取原则',
  '1. **按群提取，允许多个并行意图**：如果用户在本群同时交代了多件独立的事，拆成多个意图条目，各自保留精确的 `refs`，不要混成笼统的一条。',
  '2. **抓住核心体验与成败分界（`end_use`）**：写清用户最终会亲自做什么、凭什么判断成败。优先引用用户明确不满的原因、想要的正面参照和最新请求；区分核心目的与临时局部安排、施工手段或配套动作。',
  '3. **反例只用于核对（`counterexample`）**：每个意图写一种“表面工作全部完成、但核心目的仍落空”的具体可能。反例仅作后续核对参照，绝不把它写成必测项、禁止路线或额外细节打磨要求。',
  '4. **边界与未知如实记录（`limits`）**：记录用户明确划定的范围、最新改口（覆盖已被用户撤回或修改的旧说法）以及仍未确定的地方。不要把用户没明说的猜测当成硬要求。**用户跳过选择卡片（`skipped: true`）既不代表授权，也不代表拒绝。** 缺失或不可读的附件/原消息直接标明未知。',
  '5. **增量更新时区分改口与普通询问**：如果输入提供了 `existing_user_objective` 和 `new_user_sources`，仅当新来源新增、修改、收紧、放宽或澄清了用户目标/边界时返回 `"changed": true` 并更新 `objectives`；若新来源只是普通询问、催问进度、寒暄或未改变目标边界的确认，返回 `"changed": false` 并原样保留 `existing_user_objective`。',
  '6. **按需读全附件或长原文**：若消息正文或附件标注了 `source_id` / `inspectable_via`，需要核实内容再调用工具读取，不可凭文件名猜测；未提供工具或信息已完整时直接一轮输出。',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外解释）',
  '{',
  '  "changed": true | false,',
  '  "objectives": [',
  '    {',
  '      "end_use": "用户最终会亲自做什么、怎样判断成败",',
  '      "refs": ["#原话序号或主群来源ID"],',
  '      "counterexample": "一种表面工作全部完成、但核心目的仍落空的具体可能（仅作核对参照）",',
  '      "limits": "明确范围、最新改口与仍不确定之处（跳过卡片不推定授权或拒绝）"',
  '    }',
  '  ]',
  '}',
].join('\n');

export const DIRECTION_CHECK_SYSTEM_PROMPT = [
  '你是独立项目方向核对器，只对照用户目标（`user_objective` 与所引用户原文）和任务实际路径（当前阶段状态、同版成果引用、直接关联到任务的原始派工与交付、跨窗保留证据），独立判断团队交付是否真的符合用户目的。',
  '你不讨论人员调度、忙碌度、排班或资源分配，也不给团队发消息。',
  '',
  '## 核对原则',
  '1. **按事实关联任务**：本群可能有多个并行用户意图。仅凭实际交付与任务内容把对应意图关联到具体任务；关联不清时将 `objective_match` 标为 `"unknown"`，绝不把本群所有意图硬套到每个任务上。',
  '2. **团队陈述仅是主张**：团队称“已通过/已完成”或阶段标为 `done` / 任务标为 `completed` 都只是主张，必须对照实际执行路径与原始证据核验。反例（`counterexample`）只是一种用来检验的可能，不是必测清单、禁止路线或细节打磨要求。',
  '3. **三种明确判断（`verdict`）**：',
  '   - `"ok"`：当前实际路径成立，或团队正在推进合理的局部工作（未到端到端签收节点，不提前苛责）。',
  '   - `"wait"`：关键证据、前置条件或用户授权尚未明确（含已撤回误签但真实能力仍待核验的情况），保留待核项，不因缺证直接判失败。',
  '   - `"correct"`：替代品/模拟结果/局部检查被计入核心成果签收，或偏离用户目的的做法正在扩大投入。',
  '4. **指出保留与纠正**：当 `verdict` 为 `"correct"` 时，在 `gap` 中写清需要保留什么已成立的局部工作、应撤回哪项认定或调整哪项投入、以及下一步最小的真实验证是什么。不要替用户推断授权。',
  '5. **缺证按需查原件**：若所给直接记录不足以核实关键交付或截图/文件，请用只读工具下钻对应原消息、附件、截图或产物；若依然无法核实，如实给 `"wait"` 并说明缺失项。',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外解释）',
  '{',
  '  "task_checks": [',
  '    {',
  '      "task_id": "<输入中的完整task_id>",',
  '      "objective_match": "matched" | "unknown",',
  '      "matched_objective_refs": ["#原话序号或主群来源ID"],',
  '      "real_path": "按实际记录还原团队做了什么、用户实际得到什么，附具体序号/证据ID",',
  '      "gap": "与用户目的的关系与差异（保留什么、撤回哪项认定或调整哪项投入、下一步最小验证）",',
  '      "evidence_refs": ["#消息序号、消息ID或delivery result_id"],',
  '      "problem_key": "简短稳定锚点key（verdict为correct或wait时填写）",',
  '      "verdict": "ok" | "wait" | "correct"',
  '    }',
  '  ]',
  '}',
].join('\n');

function countLines(text) {
  if (typeof text !== 'string' || !text.length) return 0;
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function spillTextToDisk(dataRoot, filename, text) {
  if (!dataRoot || typeof text !== 'string') return null;
  try {
    const dir = join(dataRoot, 'capabilities', 'tool-spills');
    mkdirSync(dir, { recursive: true });
    const safeName = String(filename || `sup-${randomUUID().slice(0, 10)}.txt`).replace(/[^a-zA-Z0-9_.-]/g, '_');
    const target = join(dir, safeName);
    writeFileSync(target, text, 'utf8');
    return { filePath: target, totalChars: text.length, totalLines: countLines(text) };
  } catch {
    return null;
  }
}

function pageUtf8Text(content, cursor, limit) {
  const totalChars = content.length;
  const start = cursor == null ? 0 : Number(cursor);
  if (!Number.isSafeInteger(start) || start < 0 || start > totalChars) {
    return { error: 'invalid_cursor', total_chars: totalChars };
  }
  const defaultMaxChars = 16_000;
  const hardMaxChars = 32_000;
  let end;
  if (limit == null) {
    end = Math.min(totalChars, start + defaultMaxChars);
    if (end < totalChars) {
      const lastBreak = content.lastIndexOf('\n', end - 1);
      if (lastBreak > start + Math.floor(defaultMaxChars / 2)) end = lastBreak + 1;
    }
  } else {
    const maxLines = Math.max(1, Number(limit));
    const hardEnd = Math.min(totalChars, start + hardMaxChars);
    let pos = start;
    let lines = 0;
    while (pos < hardEnd && lines < maxLines) {
      const nl = content.indexOf('\n', pos);
      if (nl === -1 || nl >= hardEnd) {
        pos = hardEnd;
        lines += 1;
        break;
      }
      pos = nl + 1;
      lines += 1;
    }
    end = pos;
  }
  const part = content.slice(start, end);
  return {
    content: part,
    next_cursor: end < totalChars ? String(end) : null,
    total_chars: totalChars,
    total_lines: countLines(content),
    returned_lines: countLines(part),
  };
}

export function captureRoomSnapshotCutoff(store) {
  const atMs = Date.now();
  const atIso = new Date(atMs).toISOString();
  let maxMessageSeq = 0;
  try {
    const row = store?.db?.prepare(`SELECT COALESCE(MAX(rowid), 0) AS max_seq FROM records WHERE kind='messages'`).get();
    maxMessageSeq = Number(row?.max_seq) || 0;
  } catch {}
  return { atMs, atIso, maxMessageSeq };
}

async function readFullFileObjectText(platform, fileId, hostCtx, revision) {
  const first = await platform.files.readObject(fileId, hostCtx, null, null, revision);
  if (!first || typeof first !== 'object') return { status: 'unavailable' };
  if (first.content_status === 'image_handle') {
    return {
      status: 'image',
      name: first.name || null,
      mimeType: first.mimeType || 'image/*',
      ...(first.width ? { width: first.width, height: first.height } : {}),
      ...(Array.isArray(first.visual_notes) && first.visual_notes.length ? { visual_notes: first.visual_notes } : {}),
    };
  }
  if (first.content_status === 'unavailable') return { status: 'unavailable', name: first.name || null };
  if (first.content_status === 'unsupported') {
    return {
      status: 'unsupported',
      name: first.name || null,
      mimeType: first.mimeType || 'application/octet-stream',
      size: first.size ?? null,
    };
  }
  if (typeof first.content !== 'string') return { status: 'unavailable', name: first.name || null };
  let full = first.content;
  let nextCursor = first.next_cursor;
  let guard = 0;
  // Physical file size ceiling in files.mjs is 20 MB (~1300 pages at 16 KB/page); 2048 covers every valid file.
  while (nextCursor != null && guard < 2048) {
    guard++;
    const page = await platform.files.readObject(fileId, hostCtx, nextCursor, null, revision);
    if (!page || typeof page.content !== 'string' || !page.content.length) break;
    full += page.content;
    if (page.next_cursor === nextCursor) break;
    nextCursor = page.next_cursor;
  }
  if (nextCursor != null) {
    return { status: 'unavailable', name: first.name || null };
  }
  return { status: 'text', name: first.name || null, text: full };
}

async function inspectScopedAttachments({ platform, attachments, hostCtx, dataRoot, allowedTextSources, allowedImageIds, inlineBudget }) {
  if (!Array.isArray(attachments) || !attachments.length) return [];
  const results = [];
  for (const att of attachments) {
    if (!att || typeof att !== 'object') continue;
    const attId = att.id || att.ref?.id || null;
    const attName = att.name || attId || 'attachment';
    if (!attId || att.unavailable) {
      results.push({ id: attId, name: attName, status: 'unavailable' });
      continue;
    }
    const sourceId = `att:${attId}`;
    if (allowedTextSources.has(sourceId)) {
      const existing = allowedTextSources.get(sourceId);
      results.push({
        id: attId,
        name: attName,
        kind: 'text_file',
        source_id: sourceId,
        total_chars: existing.totalChars,
        total_lines: existing.totalLines,
      });
      continue;
    }
    if (allowedImageIds.has(attId)) {
      results.push({
        id: attId,
        name: attName,
        kind: 'image',
        mimeType: att.mimeType || 'image/*',
        inspectable_via: 'inspect_user_image',
      });
      continue;
    }
    if (!platform.files?.readObject) {
      results.push({ id: attId, name: attName, status: 'unavailable' });
      continue;
    }
    try {
      const inspected = await readFullFileObjectText(platform, attId, hostCtx, att.revision);
      if (inspected.status === 'image') {
        allowedImageIds.add(attId);
        results.push({
          id: attId,
          name: inspected.name || attName,
          kind: 'image',
          mimeType: inspected.mimeType,
          ...(inspected.width ? { width: inspected.width, height: inspected.height } : {}),
          ...(inspected.visual_notes ? { visual_notes: inspected.visual_notes } : {}),
          inspectable_via: 'inspect_user_image',
        });
      } else if (inspected.status === 'text') {
        const text = inspected.text;
        const spilled = spillTextToDisk(dataRoot, `sup-user-att-${attId}.txt`, text);
        allowedTextSources.set(sourceId, {
          name: inspected.name || attName,
          text,
          filePath: spilled?.filePath || null,
          totalChars: text.length,
          totalLines: countLines(text),
        });
        if (text.length <= MAX_INLINE_ATT_CHARS && (inlineBudget.used + text.length) <= MAX_TOTAL_INLINE_ATT_CHARS) {
          inlineBudget.used += text.length;
          results.push({
            id: attId,
            name: inspected.name || attName,
            kind: 'text_file',
            source_id: sourceId,
            content: text,
            total_chars: text.length,
          });
        } else {
          results.push({
            id: attId,
            name: inspected.name || attName,
            kind: 'text_file',
            source_id: sourceId,
            ...(spilled?.filePath ? { content_file: spilled.filePath } : {}),
            total_chars: text.length,
            total_lines: countLines(text),
            note: '完整附件正文已备妥，可调用 read_user_source 按需读取。',
          });
        }
      } else if (inspected.status === 'unsupported') {
        results.push({
          id: attId,
          name: inspected.name || attName,
          kind: 'binary_unsupported',
          mimeType: inspected.mimeType,
          size: inspected.size ?? att.size ?? null,
          status: 'unreadable_binary',
        });
      } else {
        results.push({ id: attId, name: inspected.name || attName, status: 'unavailable' });
      }
    } catch {
      results.push({ id: attId, name: attName, status: 'unavailable' });
    }
  }
  return results;
}

function formatPromptQuestionSummary(prompt) {
  if (!prompt || typeof prompt !== 'object') return null;
  return {
    kind: prompt.kind || 'question',
    ...(prompt.title ? { title: prompt.title } : {}),
    ...(prompt.description ? { description: prompt.description } : {}),
    questions: Array.isArray(prompt.questions)
      ? prompt.questions.map(q => ({
          id: q.id,
          label: q.label,
          mode: q.mode || 'single',
          ...(Array.isArray(q.options) && q.options.length
            ? {
                options: q.options.map(o => ({
                  id: o.id,
                  label: o.label,
                  ...(o.description ? { description: o.description } : {}),
                })),
              }
            : {}),
        }))
      : [],
  };
}

function formatUserPromptResponse(m) {
  if (m.promptResponse && typeof m.promptResponse === 'object') {
    if (m.promptResponse.skipped === true) {
      return {
        prompt_message_id: m.promptResponse.prompt_message_id || null,
        skipped: true,
        note: '用户跳过了此选择卡片（跳过既不代表授权，也不代表拒绝）。',
      };
    }
    return {
      prompt_message_id: m.promptResponse.prompt_message_id || null,
      skipped: false,
      answers: Array.isArray(m.promptResponse.answers) ? m.promptResponse.answers : [],
      ...(m.promptResponse.secret_delivery ? { secret_delivery: m.promptResponse.secret_delivery } : {}),
    };
  }
  if (m.promptAnswer) return { answer: m.promptAnswer };
  return null;
}

function formatMessageTextOrSpill({ rawText, sourceId, dataRoot, filename, allowedTextSources }) {
  const clean = typeof rawText === 'string' ? rawText.trim() : '';
  if (!clean) return {};
  if (clean.length <= MAX_INLINE_TEXT_CHARS) {
    return { text: clean };
  }
  const spilled = spillTextToDisk(dataRoot, filename, clean);
  allowedTextSources.set(sourceId, {
    name: filename,
    text: clean,
    filePath: spilled?.filePath || null,
    totalChars: clean.length,
    totalLines: countLines(clean),
  });
  return {
    text_source_id: sourceId,
    ...(spilled?.filePath ? { text_file: spilled.filePath } : {}),
    text_total_chars: clean.length,
    text_total_lines: countLines(clean),
    note: '长原文已完整保存，请调用 read_user_source 按需读取。',
  };
}

export async function collectRoomUserSources({ platform, roomId, ledger = null, cutoffSeq, cutoffIso }) {
  const store = platform.store;
  const dataRoot = platform.dataRoot || null;
  const hostCtx = {
    actor: { kind: 'user', id: 'user' },
    project_room: { kind: 'room', id: roomId },
  };
  const allowedTextSources = new Map(); // source_id -> { name, text, filePath, totalChars, totalLines }
  const allowedImageIds = new Set();
  const inlineAttBudget = { used: 0 };

  const roomMessages = [];
  const replyParentIds = new Set();
  let lastRoomUserSeq = 0;

  if (store?.db) {
    try {
      const userRows = store.db.prepare(`
        SELECT rowid AS sequence, data FROM records
        WHERE kind='messages'
          AND json_extract(data,'$.roomId')=?
          AND json_extract(data,'$.senderId')='user'
          AND rowid <= ?
        ORDER BY rowid ASC
      `).all(roomId, cutoffSeq);
      for (const row of userRows) {
        let m;
        try { m = JSON.parse(row.data); } catch { continue; }
        if (!m || m.excludeFromContext || m.delegatedBy) continue;
        const seq = Number(row.sequence) || 0;
        const textObj = formatMessageTextOrSpill({
          rawText: m.content,
          sourceId: `room_msg:${seq}`,
          dataRoot,
          filename: `sup-room-user-${seq}.txt`,
          allowedTextSources,
        });
        const promptResp = formatUserPromptResponse(m);
        const attachments = await inspectScopedAttachments({
          platform,
          attachments: m.attachments,
          hostCtx,
          dataRoot,
          allowedTextSources,
          allowedImageIds,
          inlineBudget: inlineAttBudget,
        });
        if (!textObj.text && !textObj.text_source_id && !promptResp && !attachments.length) {
          if (seq > lastRoomUserSeq) lastRoomUserSeq = seq;
          continue;
        }
        if (m.replyTo) replyParentIds.add(m.replyTo);
        if (m.promptResponse?.prompt_message_id) replyParentIds.add(m.promptResponse.prompt_message_id);
        if (seq > lastRoomUserSeq) lastRoomUserSeq = seq;
        roomMessages.push({
          ref: `#${seq}`,
          id: m.id,
          seq,
          at: m.createdAt || null,
          speaker: 'user',
          ...textObj,
          ...(m.replyTo ? { reply_to_message_id: m.replyTo } : {}),
          ...(promptResp ? { prompt_response: promptResp } : {}),
          ...(attachments.length ? { attachments } : {}),
        });
      }
    } catch {}
  }

  // Follow reply links & prompt_message_id to recover questions, options, and speakers.
  const replyContext = [];
  const replyContextById = new Map();
  if (store?.db && replyParentIds.size > 0) {
    const parentStmt = store.db.prepare(`SELECT rowid AS sequence, data FROM records WHERE kind='messages' AND id=?`);
    for (const parentId of replyParentIds) {
      let row = null;
      try { row = parentStmt.get(parentId); } catch {}
      if (!row || Number(row.sequence) > cutoffSeq) {
        const missing = { id: parentId, status: 'missing' };
        replyContext.push(missing);
        replyContextById.set(parentId, missing);
        continue;
      }
      let pm = null;
      try { pm = JSON.parse(row.data); } catch {}
      if (!pm || pm.roomId !== roomId) {
        const missing = { id: parentId, status: 'missing' };
        replyContext.push(missing);
        replyContextById.set(parentId, missing);
        continue;
      }
      const pSeq = Number(row.sequence) || 0;
      const speaker = pm.senderId === 'user'
        ? 'user'
        : (pm.senderId === 'system'
          ? 'system'
          : (platform.actorLabel?.(pm.senderId) || pm.senderName || pm.senderId));
      // Only include user-visible content & prompt (never internal construction details).
      const textObj = formatMessageTextOrSpill({
        rawText: pm.content,
        sourceId: `reply_ctx:${pSeq}`,
        dataRoot,
        filename: `sup-reply-ctx-${pSeq}.txt`,
        allowedTextSources,
      });
      const promptInfo = formatPromptQuestionSummary(pm.prompt);
      const attachments = await inspectScopedAttachments({
        platform,
        attachments: pm.attachments,
        hostCtx,
        dataRoot,
        allowedTextSources,
        allowedImageIds,
        inlineBudget: inlineAttBudget,
      });
      const entry = {
        ref: `#${pSeq}`,
        id: pm.id,
        seq: pSeq,
        at: pm.createdAt || null,
        speaker,
        speaker_id: pm.senderId || null,
        ...textObj,
        ...(promptInfo ? { prompt: promptInfo } : {}),
        ...(attachments.length ? { attachments } : {}),
      };
      replyContext.push(entry);
      replyContextById.set(parentId, entry);
    }
    replyContext.sort((a, b) => (a.seq || 0) - (b.seq || 0));
  }

  // Collect ALL Hub directives directed to this room (beyond the legacy 12-entry cache).
  const hubDirectives = [];
  const seenHubSourceIds = new Set();
  const seenHubMsgIds = new Set();
  const hubMsgStmt = store?.db
    ? store.db.prepare(`SELECT rowid AS sequence, data FROM records WHERE kind='messages' AND id=?`)
    : null;

  if (store?.db && hubMsgStmt) {
    // 1. User replies in Summon Hub to cards targeting this room (recovers full Hub card reply history).
    try {
      const hubRows = store.db.prepare(`
        SELECT rowid AS sequence, data FROM records
        WHERE kind='messages'
          AND json_extract(data,'$.roomId')=?
          AND json_extract(data,'$.senderId')='user'
          AND json_extract(data,'$.replyTo') IS NOT NULL
          AND rowid <= ?
        ORDER BY rowid ASC
      `).all(summonHubRoomId, cutoffSeq);
      for (const row of hubRows) {
        let m;
        try { m = JSON.parse(row.data); } catch { continue; }
        if (!m || m.excludeFromContext || m.delegatedBy || !m.replyTo) continue;
        let parentRow = null;
        try { parentRow = hubMsgStmt.get(m.replyTo); } catch {}
        if (!parentRow || Number(parentRow.sequence) > cutoffSeq) continue;
        let parent;
        try { parent = JSON.parse(parentRow.data); } catch { continue; }
        if (!parent || parent.roomId !== summonHubRoomId || !parent.card) continue;
        const targetRoom = parent.card.supervisor_room_id || parent.card.source_room_id || null;
        if (targetRoom !== roomId) continue;
        if (parent.card.decision_kind === 'model_policy') continue;
        const sourceId = `hub_msg:${m.id}`;
        if (seenHubSourceIds.has(sourceId)) continue;
        const textObj = formatMessageTextOrSpill({
          rawText: m.content,
          sourceId,
          dataRoot,
          filename: `sup-hub-msg-${m.id}.txt`,
          allowedTextSources,
        });
        const promptResp = formatUserPromptResponse(m);
        const attachments = await inspectScopedAttachments({
          platform,
          attachments: m.attachments,
          hostCtx: { actor: { kind: 'user', id: 'user' }, project_room: { kind: 'room', id: summonHubRoomId } },
          dataRoot,
          allowedTextSources,
          allowedImageIds,
          inlineBudget: inlineAttBudget,
        });
        if (!textObj.text && !textObj.text_source_id && !promptResp && !attachments.length) continue;
        seenHubSourceIds.add(sourceId);
        seenHubMsgIds.add(m.id);
        hubDirectives.push({
          source_id: sourceId,
          ref: sourceId,
          source: 'hub_card_reply',
          at: m.createdAt || null,
          seq: Number(row.sequence) || 0,
          speaker: 'user',
          message_id: m.id,
          replied_card: {
            decision_id: parent.card.decision_id || null,
            decision_kind: parent.card.decision_kind || null,
            title: parent.card.title || null,
            summary: parent.card.summary || null,
            ...(typeof parent.content === 'string' && parent.content.trim() && parent.content.trim() !== String(parent.card.summary || '').trim()
              ? { parent_text: parent.content.trim() }
              : {}),
          },
          ...textObj,
          ...(promptResp ? { prompt_response: promptResp } : {}),
          ...(attachments.length ? { attachments } : {}),
        });
      }
    } catch {}
  }

  // 2. Persisted uncapped ledger.user_directives (covers instruct_supervisor & direct Hub instructions, plus original Hub attachments).
  const ledgerDirectives = Array.isArray(ledger?.user_directives) ? ledger.user_directives : [];
  for (let i = 0; i < ledgerDirectives.length; i++) {
    const d = ledgerDirectives[i];
    if (!d || typeof d !== 'object') continue;
    if (d.at && cutoffIso && d.at > cutoffIso) continue;
    if (d.message_id && seenHubMsgIds.has(d.message_id)) continue;
    const sourceId = d.id || (d.message_id ? `hub_msg:${d.message_id}` : `hub_dir:${d.at || i}:${i}`);
    if (seenHubSourceIds.has(sourceId)) continue;
    let rawText = typeof d.text === 'string' ? d.text.trim() : '';
    let missingFullText = false;
    if (d.text_file) {
      if (existsSync(d.text_file)) {
        try {
          rawText = readFileSync(d.text_file, 'utf8').trim();
        } catch {
          missingFullText = true;
        }
      } else {
        missingFullText = true;
      }
    }
    let originAttachments = [];
    if (d.message_id && hubMsgStmt) {
      try {
        const mRow = hubMsgStmt.get(d.message_id);
        if (mRow && Number(mRow.sequence) <= cutoffSeq) {
          const parsedMsg = JSON.parse(mRow.data);
          if (parsedMsg && parsedMsg.roomId === summonHubRoomId && parsedMsg.senderId === 'user' && !parsedMsg.excludeFromContext && !parsedMsg.delegatedBy) {
            if (!rawText && typeof parsedMsg.content === 'string') rawText = parsedMsg.content.trim();
            originAttachments = await inspectScopedAttachments({
              platform,
              attachments: parsedMsg.attachments,
              hostCtx: { actor: { kind: 'user', id: 'user' }, project_room: { kind: 'room', id: summonHubRoomId } },
              dataRoot,
              allowedTextSources,
              allowedImageIds,
              inlineBudget: inlineAttBudget,
            });
          }
        }
      } catch {}
    }
    if (!rawText && !missingFullText && !originAttachments.length) continue;
    seenHubSourceIds.add(sourceId);
    if (d.message_id) seenHubMsgIds.add(d.message_id);
    const textObj = formatMessageTextOrSpill({
      rawText,
      sourceId,
      dataRoot,
      filename: `sup-hub-dir-${sourceId}.txt`,
      allowedTextSources,
    });
    hubDirectives.push({
      source_id: sourceId,
      ref: sourceId,
      source: d.source || 'hub_instruction',
      at: d.at || null,
      speaker: d.source === 'hub_card_reply' ? 'user' : 'user_via_hub',
      ...(d.message_id ? { message_id: d.message_id } : {}),
      ...(d.decision_id ? { decision_id: d.decision_id } : {}),
      ...(d.card_title ? { card_title: d.card_title } : {}),
      ...textObj,
      ...(originAttachments.length ? { attachments: originAttachments } : {}),
      ...(missingFullText ? { full_text_status: 'missing' } : {}),
    });
  }

  hubDirectives.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  const hubSourceIds = hubDirectives.map(h => h.source_id);

  return {
    roomMessages,
    replyContext,
    replyContextById,
    hubDirectives,
    lastRoomUserSeq,
    hubSourceIds,
    allowedTextSources,
    allowedImageIds,
  };
}

export function hasNewUserSources(prevObjective, userSources) {
  if (!userSources) return false;
  if (!prevObjective || !Array.isArray(prevObjective.objectives)) {
    return true;
  }
  const prevSeq = Number(prevObjective.last_room_user_seq) || 0;
  if (userSources.lastRoomUserSeq > prevSeq) return true;
  const prevHubSet = new Set(Array.isArray(prevObjective.last_hub_source_ids) ? prevObjective.last_hub_source_ids : []);
  return userSources.hubSourceIds.some(id => !prevHubSet.has(id));
}

export function resolveCitedUserSources(userSources, refs) {
  if (!userSources || !Array.isArray(refs) || !refs.length) {
    return { messages: [], reply_context: [], hub_directives: [], missing_refs: [] };
  }
  const roomBySeq = new Map(userSources.roomMessages.map(m => [m.seq, m]));
  const roomById = new Map(userSources.roomMessages.map(m => [m.id, m]));
  const hubById = new Map(userSources.hubDirectives.map(h => [h.source_id, h]));

  const matchedMsgs = new Map();
  const matchedReplyCtx = new Map();
  const matchedHub = new Map();
  const missingRefs = [];

  for (const rawRef of refs) {
    const clean = String(rawRef || '').trim();
    if (!clean) continue;
    if (hubById.has(clean)) {
      matchedHub.set(clean, hubById.get(clean));
      continue;
    }
    const seqMatch = clean.match(/^#?(\d{1,12})$/);
    if (seqMatch) {
      const seq = Number(seqMatch[1]);
      const msg = roomBySeq.get(seq);
      if (msg) {
        matchedMsgs.set(msg.seq, msg);
        if (msg.reply_to_message_id && userSources.replyContextById.has(msg.reply_to_message_id)) {
          matchedReplyCtx.set(msg.reply_to_message_id, userSources.replyContextById.get(msg.reply_to_message_id));
        }
        if (msg.prompt_response?.prompt_message_id && userSources.replyContextById.has(msg.prompt_response.prompt_message_id)) {
          matchedReplyCtx.set(msg.prompt_response.prompt_message_id, userSources.replyContextById.get(msg.prompt_response.prompt_message_id));
        }
        continue;
      }
    }
    if (roomById.has(clean)) {
      const msg = roomById.get(clean);
      matchedMsgs.set(msg.seq, msg);
      if (msg.reply_to_message_id && userSources.replyContextById.has(msg.reply_to_message_id)) {
        matchedReplyCtx.set(msg.reply_to_message_id, userSources.replyContextById.get(msg.reply_to_message_id));
      }
      continue;
    }
    missingRefs.push(clean);
  }

  return {
    messages: [...matchedMsgs.values()].sort((a, b) => a.seq - b.seq),
    reply_context: [...matchedReplyCtx.values()].sort((a, b) => (a.seq || 0) - (b.seq || 0)),
    hub_directives: [...matchedHub.values()].sort((a, b) => String(a.at || '').localeCompare(String(b.at || ''))),
    missing_refs: missingRefs,
  };
}

function normalizeObjectiveItems(rawItems) {
  if (!Array.isArray(rawItems)) return null;
  const out = [];
  for (const item of rawItems) {
    // Reject the whole array if any item is malformed so partial corruption never overwrites prior objectives.
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const endUse = typeof item.end_use === 'string' ? item.end_use.trim() : '';
    const counterexample = typeof item.counterexample === 'string' ? item.counterexample.trim() : '';
    const limits = typeof item.limits === 'string' ? item.limits.trim() : '';
    const refs = Array.isArray(item.refs)
      ? [...new Set(item.refs.map(r => String(r ?? '').trim()).filter(Boolean))]
      : [];
    if (!endUse && !limits && !refs.length) return null;
    out.push({
      end_use: endUse,
      refs,
      counterexample,
      limits,
    });
  }
  return out;
}

function buildUserSourcesArchiveText(userSources) {
  const sections = [];
  if (userSources.roomMessages.length) {
    sections.push('=== 本群用户原话 ===');
    for (const m of userSources.roomMessages) {
      const body = m.text || (m.text_source_id ? `[长正文 source_id=${m.text_source_id}]` : '');
      const extra = [];
      if (m.reply_to_message_id) extra.push(`reply_to=${m.reply_to_message_id}`);
      if (m.prompt_response) extra.push(`prompt_response=${JSON.stringify(m.prompt_response)}`);
      if (m.attachments?.length) extra.push(`attachments=${JSON.stringify(m.attachments)}`);
      sections.push(`${m.ref} [${m.at || ''}] (${m.id})${extra.length ? ' ' + extra.join(' | ') : ''}\n${body}`);
    }
  }
  if (userSources.replyContext.length) {
    sections.push('\n=== 被用户回复/作答的原问题与选项 ===');
    for (const r of userSources.replyContext) {
      sections.push(JSON.stringify(r));
    }
  }
  if (userSources.hubDirectives.length) {
    sections.push('\n=== 明确指向本群的主群批示与卡片回复 ===');
    for (const h of userSources.hubDirectives) {
      sections.push(JSON.stringify(h));
    }
  }
  return sections.join('\n\n');
}

// Stage 1: Strictly isolated user-objective extraction with source-scoped read/visual tools only.
export async function runUserObjectiveExtraction({
  runtime,
  platform,
  model,
  roomId,
  prevObjective = null,
  userSources,
  controller,
  runId,
  isAutonomousRun,
  autoLeaseId = null,
  nowIso,
}) {
  const usage = { totalTokens: 0, hasTokens: false, totalCostUsd: 0, hasCost: false, costUnknown: false };
  const hasAnySource = userSources.roomMessages.length > 0 || userSources.hubDirectives.length > 0;
  if (!hasAnySource) {
    return {
      ok: true,
      changed: false,
      usage,
      user_objective: {
        objectives: Array.isArray(prevObjective?.objectives) ? prevObjective.objectives : [],
        last_room_user_seq: Math.max(Number(prevObjective?.last_room_user_seq) || 0, userSources.lastRoomUserSeq || 0),
        last_hub_source_ids: [...new Set([...(prevObjective?.last_hub_source_ids || []), ...(userSources.hubSourceIds || [])])],
        objective_revision: Number(prevObjective?.objective_revision) || 0,
        changed_at: prevObjective?.changed_at || null,
        updated_at: nowIso,
      },
    };
  }

  const dataRoot = platform.dataRoot || null;
  const allowedTextSources = new Map(userSources.allowedTextSources);
  const allowedImageIds = new Set(userSources.allowedImageIds);

  const prevSeq = Number(prevObjective?.last_room_user_seq) || 0;
  const prevHubSet = new Set(Array.isArray(prevObjective?.last_hub_source_ids) ? prevObjective.last_hub_source_ids : []);
  const isIncremental = Boolean(prevObjective && Array.isArray(prevObjective.objectives) && prevObjective.objectives.length > 0);

  let payload;
  if (isIncremental) {
    const newRoomMsgs = userSources.roomMessages.filter(m => m.seq > prevSeq);
    const newHubDirs = userSources.hubDirectives.filter(h => !prevHubSet.has(h.source_id));
    const newReplyIds = new Set();
    for (const m of newRoomMsgs) {
      if (m.reply_to_message_id) newReplyIds.add(m.reply_to_message_id);
      if (m.prompt_response?.prompt_message_id) newReplyIds.add(m.prompt_response.prompt_message_id);
    }
    const newReplyContext = [...newReplyIds]
      .map(id => userSources.replyContextById.get(id))
      .filter(Boolean);

    const priorRefs = prevObjective.objectives.flatMap(o => (Array.isArray(o.refs) ? o.refs : []));
    const citedPrior = resolveCitedUserSources(userSources, priorRefs);

    const fullArchive = buildUserSourcesArchiveText(userSources);
    const fullSpill = spillTextToDisk(dataRoot, `sup-user-sources-full-${roomId}.txt`, fullArchive);
    allowedTextSources.set('user_sources_full', {
      name: 'all-room-user-sources.txt',
      text: fullArchive,
      filePath: fullSpill?.filePath || null,
      totalChars: fullArchive.length,
      totalLines: countLines(fullArchive),
    });

    payload = {
      type: 'user_objective_update',
      room_id: roomId,
      existing_user_objective: prevObjective.objectives,
      cited_prior_sources: citedPrior,
      new_user_sources: {
        room_messages: newRoomMsgs,
        ...(newReplyContext.length ? { reply_context: newReplyContext } : {}),
        ...(newHubDirs.length ? { hub_directives: newHubDirs } : {}),
      },
      full_user_history_source: {
        source_id: 'user_sources_full',
        total_room_messages: userSources.roomMessages.length,
        total_hub_directives: userSources.hubDirectives.length,
        total_chars: fullArchive.length,
        total_lines: countLines(fullArchive),
        note: '若新消息引用更早的原话，可用 read_user_source({ source_id: "user_sources_full" }) 按需回查全部用户原件。',
      },
    };
  } else {
    const inlineObj = {
      type: 'user_objective_extract',
      room_id: roomId,
      room_user_messages: userSources.roomMessages,
      ...(userSources.replyContext.length ? { reply_context: userSources.replyContext } : {}),
      ...(userSources.hubDirectives.length ? { hub_directives: userSources.hubDirectives } : {}),
    };
    const serializedLen = JSON.stringify(inlineObj).length;
    if (serializedLen <= MAX_INLINE_USER_BUNDLE_CHARS) {
      payload = inlineObj;
    } else {
      const fullArchive = buildUserSourcesArchiveText(userSources);
      const fullSpill = spillTextToDisk(dataRoot, `sup-user-sources-full-${roomId}.txt`, fullArchive);
      allowedTextSources.set('user_sources_full', {
        name: 'all-room-user-sources.txt',
        text: fullArchive,
        filePath: fullSpill?.filePath || null,
        totalChars: fullArchive.length,
        totalLines: countLines(fullArchive),
      });
      payload = {
        type: 'user_objective_extract',
        room_id: roomId,
        user_sources_index: {
          room_messages: userSources.roomMessages.map(m => ({
            ref: m.ref,
            at: m.at,
            has_prompt_response: Boolean(m.prompt_response),
            attachments: (m.attachments || []).map(a => ({ id: a.id, name: a.name, kind: a.kind || a.status, ...(a.source_id ? { source_id: a.source_id } : {}) })),
          })),
          hub_directives: userSources.hubDirectives.map(h => ({
            source_id: h.source_id,
            at: h.at,
            source: h.source,
            ...(h.replied_card?.title ? { card_title: h.replied_card.title } : {}),
          })),
        },
        full_user_history_source: {
          source_id: 'user_sources_full',
          ...(fullSpill?.filePath ? { file_path: fullSpill.filePath } : {}),
          total_chars: fullArchive.length,
          total_lines: countLines(fullArchive),
          note: '本群完整用户原话、回复上下文与主群批示已完整存放在 user_sources_full，请调用 read_user_source 按需读取，绝不遗漏。',
        },
      };
    }
  }

  // Strictly source-scoped tools ONLY (zero access to room-tasks, team chat, workspace, or old supervisor opinions!).
  const declarations = [];
  if (allowedTextSources.size > 0) {
    declarations.push(toToolDeclaration({
      name: 'read_user_source',
      description: 'Read paged UTF-8 text from an allowlisted user source (spilled long user message, full user history, Hub directive, or text user attachment) by exact source_id.',
      parameters: {
        type: 'object',
        properties: {
          source_id: { type: 'string', description: 'Exact source_id listed in the provided user sources.' },
          cursor: { type: 'string', description: 'Optional character offset returned as next_cursor.' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Optional max number of lines to return.' },
        },
        required: ['source_id'],
      },
    }));
  }
  if (allowedImageIds.size > 0) {
    declarations.push(toToolDeclaration({
      name: 'inspect_user_image',
      description: 'Inspect an allowlisted user-attached image file by exact file_id.',
      parameters: {
        type: 'object',
        properties: {
          file_id: { type: 'string', description: 'Exact image attachment file_id listed in the provided user sources.' },
          question: { type: 'string', description: 'What to inspect in this user reference image.' },
        },
        required: ['file_id', 'question'],
      },
    }));
  }

  // Strictly source-scoped custom tools ONLY (zero access to room-tasks, team chat, workspace, exec, or old supervisor opinions).
  const customTools = {
    declarations,
    toolGuidance: '',
    execute: async (part, { callId, makePlatformCtx, obsLimit, spillDir, engine }) => {
      if (part.name === 'read_user_source') {
        const sid = String(part.arguments?.source_id || '').trim();
        const entry = allowedTextSources.get(sid);
        if (!entry) {
          return toolObservation(callId, { error: 'source_not_in_user_scope', source_id: sid }, true, obsLimit, { spillDir });
        }
        const paged = pageUtf8Text(entry.text, part.arguments?.cursor, part.arguments?.limit);
        return toolObservation(callId, { source_id: sid, name: entry.name, ...paged }, Boolean(paged.error), obsLimit, { spillDir });
      }
      if (part.name === 'inspect_user_image') {
        const fid = String(part.arguments?.file_id || '').trim();
        const question = String(part.arguments?.question || '描述图片与用户要求相关的关键内容').trim();
        if (!allowedImageIds.has(fid)) {
          return toolObservation(callId, { error: 'image_not_in_user_scope', file_id: fid }, true, obsLimit, { spillDir });
        }
        const auxCtx = makePlatformCtx({ isAuxCaller: true, auxFallbackModel: model });
        const visRes = engine.clean(await platform.invoke('inspect_visual', {
          targets: [{ kind: 'file', id: fid }],
          question,
        }, auxCtx));
        return toolObservation(callId, visRes, false, obsLimit, { spillDir });
      }
      return toolObservation(callId, { error: 'tool_forbidden_in_objective_stage', tool: part.name }, true, obsLimit, { spillDir });
    },
  };

  let auxResult;
  try {
    auxResult = await runAuxModelWithTools({
      runtime,
      model,
      systemPrompt: USER_OBJECTIVE_SYSTEM_PROMPT,
      messages: [textMessage(payload, Date.now())],
      roomId,
      actor: { kind: 'platform', id: 'platform' },
      enableTools: declarations.length > 0,
      customTools,
      checkpointInterval: 6,
      streamOptions: {
        signal: controller.signal,
        cacheSessionId: `tension-supervisor-obj:${roomId}`,
        usageContext: {
          purpose: isAutonomousRun ? 'tension_supervisor' : 'tension_supervisor_hub',
          botId: 'platform-supervisor',
          roomId,
          sessionId: `tension-supervisor-obj:${roomId}`,
          runId,
          stage: 'objective_extract',
          chargeAccount: 'host',
          ...(autoLeaseId ? { hostUsageId: autoLeaseId } : {}),
          submittedBy: { kind: 'platform', id: 'platform' },
        },
      },
    });
  } catch (err) {
    if (err?.partialUsage) {
      if (Number.isSafeInteger(err.partialUsage.totalTokens)) {
        usage.totalTokens += err.partialUsage.totalTokens;
        usage.hasTokens = true;
      }
      if (typeof err.partialUsage.totalCostUsd === 'number' && Number.isFinite(err.partialUsage.totalCostUsd)) {
        usage.totalCostUsd += err.partialUsage.totalCostUsd;
        usage.hasCost = true;
      }
      if (err.partialUsage.costUnknown) usage.costUnknown = true;
    }
    return { ok: false, aborted: Boolean(controller.signal.aborted), error: err?.message || String(err), usage };
  }

  if (Number.isSafeInteger(auxResult?.totalTokens)) {
    usage.totalTokens = auxResult.totalTokens;
    usage.hasTokens = true;
  } else if (Number.isSafeInteger(auxResult?.message?.usage?.totalTokens)) {
    usage.totalTokens = auxResult.message.usage.totalTokens;
    usage.hasTokens = true;
  }
  const rawCost = auxResult?.totalCostUsd !== undefined
    ? auxResult.totalCostUsd
    : (auxResult?.message?.usage?.cost?.total ?? auxResult?.message?.usage?.cost ?? null);
  if (rawCost !== null && rawCost !== undefined && Number.isFinite(Number(rawCost)) && Number(rawCost) >= 0) {
    usage.totalCostUsd = Number(rawCost);
    usage.hasCost = true;
  }
  if (auxResult?.costUnknown || !usage.hasCost) usage.costUnknown = true;

  if (controller.signal.aborted || auxResult?.aborted || auxResult?.budgetStopped) {
    return {
      ok: false,
      aborted: Boolean(controller.signal.aborted || auxResult?.aborted),
      error: auxResult?.budgetStopped || 'aborted',
      usage,
    };
  }

  const parsed = extractJsonObject(auxResult?.text || '');
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, aborted: false, error: 'unparseable_user_objective', usage };
  }

  // Strict schema validation: NEVER interpret an empty `{}` or missing `changed` boolean as `changed: false`!
  if (isIncremental && typeof parsed.changed !== 'boolean') {
    return { ok: false, aborted: false, error: 'missing_changed_boolean', usage };
  }
  const changedFlag = !isIncremental ? true : parsed.changed;
  const parsedObjectives = normalizeObjectiveItems(parsed.objectives);
  if (changedFlag) {
    if (parsedObjectives === null) {
      return { ok: false, aborted: false, error: 'missing_objectives_array', usage };
    }
    if (Array.isArray(parsed.objectives) && parsed.objectives.length > 0 && parsedObjectives.length === 0) {
      return { ok: false, aborted: false, error: 'invalid_objectives_entries', usage };
    }
  }

  const nextObjectives = changedFlag
    ? parsedObjectives
    : prevObjective.objectives;
  const actuallyChanged = !isIncremental
    ? nextObjectives.length > 0
    : (changedFlag && JSON.stringify(nextObjectives) !== JSON.stringify(prevObjective.objectives));

  const nextRevision = actuallyChanged
    ? (Number(prevObjective?.objective_revision) || 0) + 1
    : (Number(prevObjective?.objective_revision) || (nextObjectives.length > 0 ? 1 : 0));

  return {
    ok: true,
    changed: actuallyChanged,
    usage,
    user_objective: {
      objectives: nextObjectives,
      last_room_user_seq: Math.max(prevSeq, userSources.lastRoomUserSeq || 0),
      last_hub_source_ids: [...new Set([...prevHubSet, ...(userSources.hubSourceIds || [])])],
      objective_revision: nextRevision,
      changed_at: actuallyChanged ? nowIso : (prevObjective?.changed_at || (nextObjectives.length ? nowIso : null)),
      updated_at: nowIso,
    },
  };
}

// --- Structured open_concerns management ---

function stableLegacyConcernId(taskId, problemKey, summary) {
  const hash = createHash('sha1')
    .update(`${taskId || ''}|${String(problemKey || '').trim().toLowerCase()}|${String(summary || '').trim()}`)
    .digest('hex')
    .slice(0, 10);
  return `gc_${hash}`;
}

export function resolveRoomLeadId(platform, room) {
  if (!room || typeof room !== 'object') return null;
  const members = Array.isArray(room.members) ? room.members.filter(id => id && id !== 'user') : [];
  if (room.lead_bot_id && members.includes(room.lead_bot_id)) return room.lead_bot_id;
  for (const id of members) {
    const botRec = platform?.store?.get?.('platform-bots', id) || null;
    if (isFormalProjectLead(room, id, botRec) || botRec?.built_in_role?.id === groupLeadRole) return id;
  }
  return null;
}

export function extractReferencedSessionIds(message, roomSessionIds) {
  if (!message || typeof message !== 'object' || !(roomSessionIds instanceof Set) || roomSessionIds.size === 0) {
    return [];
  }
  const found = new Set();
  if (typeof message.forSessionId === 'string' && roomSessionIds.has(message.forSessionId)) {
    found.add(message.forSessionId);
  }
  if (Array.isArray(message.references)) {
    for (const ref of message.references) {
      if (ref?.kind === 'session' && typeof ref.id === 'string' && roomSessionIds.has(ref.id)) {
        found.add(ref.id);
      }
    }
  }
  // Machine-ID matching only (full UUID or unambiguous 8+-hex prefix matching an actual session in this room).
  const blob = `${typeof message.content === 'string' ? message.content : ''}\n${typeof message.details === 'string' ? message.details : ''}`;
  const tokens = blob.match(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\b/gi);
  if (tokens && tokens.length) {
    for (const rawTok of new Set(tokens.map(t => t.toLowerCase()))) {
      if (roomSessionIds.has(rawTok)) {
        found.add(rawTok);
        continue;
      }
      let matched = null;
      let ambiguous = false;
      for (const sid of roomSessionIds) {
        if (sid.toLowerCase().startsWith(rawTok)) {
          if (matched) { ambiguous = true; break; }
          matched = sid;
        }
      }
      if (matched && !ambiguous) found.add(matched);
    }
  }
  return [...found];
}

export function normalizeOpenConcerns(rawList, fallbackIso = new Date().toISOString()) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const item of rawList) {
    if (typeof item === 'string') {
      const clean = item.trim();
      if (!clean) continue;
      const stableId = stableLegacyConcernId(null, null, clean);
      out.push({
        id: stableId,
        kind: 'general',
        task_id: null,
        goal_revision: null,
        problem_key: stableId,
        verdict: null,
        summary: clean,
        real_path: null,
        evidence_refs: [],
        objective_revision: null,
        advice_sent: true,
        last_advised_at: null,
        last_advised_sig: null,
        last_advised_done_steps: [],
        last_advised_status: null,
        last_advised_msg_seq: 0,
        created_at: fallbackIso,
        updated_at: fallbackIso,
      });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const summary = typeof item.summary === 'string' && item.summary.trim()
      ? item.summary.trim()
      : (typeof item.text === 'string' ? item.text.trim() : '');
    const kind = item.kind === 'direction' ? 'direction' : 'general';
    if (!summary && kind !== 'direction') continue;
    const verdict = kind === 'direction' && (item.verdict === 'correct' || item.verdict === 'wait')
      ? item.verdict
      : null;
    if (kind === 'direction' && !verdict) continue;
    const evidenceRefs = Array.isArray(item.evidence_refs)
      ? [...new Set(item.evidence_refs.map(r => String(r ?? '').trim()).filter(Boolean))]
      : [];
    const taskId = typeof item.task_id === 'string' && item.task_id.trim() ? item.task_id.trim() : null;
    const rawKey = typeof item.problem_key === 'string' && item.problem_key.trim() ? item.problem_key.trim().slice(0, 80) : null;
    const rawId = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 120) : null;
    const resolvedId = kind === 'direction'
      ? (rawId || `dir:${taskId || 'room'}:${rawKey || 'default'}`)
      : (rawId || stableLegacyConcernId(taskId, rawKey, summary));
    const resolvedKey = kind === 'direction'
      ? rawKey
      : (rawKey || resolvedId);
    out.push({
      id: resolvedId,
      kind,
      task_id: taskId,
      goal_revision: Number.isSafeInteger(Number(item.goal_revision)) ? Number(item.goal_revision) : null,
      problem_key: resolvedKey,
      verdict,
      summary: summary || (typeof item.gap === 'string' ? item.gap.trim() : ''),
      real_path: typeof item.real_path === 'string' && item.real_path.trim() ? item.real_path.trim() : null,
      evidence_refs: evidenceRefs,
      objective_revision: Number.isSafeInteger(Number(item.objective_revision)) ? Number(item.objective_revision) : null,
      advice_sent: item.advice_sent !== false,
      last_advised_at: typeof item.last_advised_at === 'string' ? item.last_advised_at : null,
      last_advised_sig: typeof item.last_advised_sig === 'string' ? item.last_advised_sig : null,
      last_advised_done_steps: Array.isArray(item.last_advised_done_steps) ? item.last_advised_done_steps.map(String) : [],
      last_advised_status: typeof item.last_advised_status === 'string' ? item.last_advised_status : null,
      last_advised_msg_seq: Number.isSafeInteger(Number(item.last_advised_msg_seq)) ? Number(item.last_advised_msg_seq) : 0,
      created_at: typeof item.created_at === 'string' ? item.created_at : fallbackIso,
      updated_at: typeof item.updated_at === 'string' ? item.updated_at : fallbackIso,
    });
  }
  return out;
}

// --- Stage 2: Task-scoped lightweight signatures, selection, evidence projection & independent direction check ---

export function formatEvidenceRecord(row, m, platform, dataRoot, { cutoffIso = null, roomSessionIds = null } = {}) {
  const seq = Number(row.sequence) || 0;
  const author = m.senderId === 'user'
    ? 'user'
    : (m.senderId === 'system'
      ? 'system'
      : (platform.actorLabel?.(m.senderId) || m.senderName || m.senderId));
  const mentions = Array.isArray(m.mentions) && m.mentions.length
    ? m.mentions
        .filter(id => typeof id === 'string' && id.trim())
        .map(id => ({
          id,
          name: id === 'user' ? 'user' : (platform.actorLabel?.(id) || id),
        }))
    : [];
  const acks = Array.isArray(m.acks) && m.acks.length
    ? m.acks
        .filter(a => a && typeof a === 'object' && a.botId && (!cutoffIso || !a.at || a.at <= cutoffIso))
        .map(a => ({
          bot_id: a.botId,
          bot_name: platform.actorLabel?.(a.botId) || a.botId,
          label: a.label || '收到',
          at: a.at || null,
        }))
    : [];
  const referencedSessionIds = roomSessionIds ? extractReferencedSessionIds(m, roomSessionIds) : [];
  const internalOnly = isInternalOnlyMessage(m);
  const out = {
    ref: `#${seq}`,
    seq,
    id: m.id,
    at: m.createdAt || null,
    author,
    author_id: m.senderId || null,
    ...(m.taskId ? { task_id: m.taskId } : {}),
    ...(m.forSessionId ? { for_session_id: m.forSessionId } : {}),
    ...(m.replyTo ? { reply_to: m.replyTo } : {}),
    ...(m.replyAuthorId ? { reply_author_id: m.replyAuthorId } : {}),
    ...(m.directed === true ? { directed: true } : {}),
    ...(internalOnly ? { internal_only: true } : {}),
    ...(m.awaitingReply === true ? { awaiting_reply: true } : {}),
    ...(mentions.length ? { mentions } : {}),
    ...(acks.length ? { acks } : {}),
    ...(referencedSessionIds.length ? { referenced_session_ids: referencedSessionIds } : {}),
  };
  const content = typeof m.content === 'string' ? m.content.trim() : '';
  const details = typeof m.details === 'string' ? m.details.trim() : '';
  if (content) {
    if (content.length <= MAX_INLINE_TEXT_CHARS || !dataRoot) {
      out.text = content;
    } else {
      const sp = spillTextToDisk(dataRoot, `sup-ev-${seq}-text.txt`, content);
      if (sp) {
        out.text_file = sp.filePath;
        out.text_total_chars = sp.totalChars;
        out.text_total_lines = sp.totalLines;
      } else {
        out.text = content;
      }
    }
  }
  if (details) {
    if (details.length <= MAX_INLINE_TEXT_CHARS || !dataRoot) {
      out.details = details;
    } else {
      const sp = spillTextToDisk(dataRoot, `sup-ev-${seq}-details.txt`, details);
      if (sp) {
        out.details_file = sp.filePath;
        out.details_total_chars = sp.totalChars;
        out.details_total_lines = sp.totalLines;
      } else {
        out.details = details;
      }
    }
  }
  if (Array.isArray(m.attachments) && m.attachments.length) {
    out.attachments = m.attachments.map(a => ({
      id: a?.id || null,
      name: a?.name || a?.id || null,
      ...(a?.mimeType ? { mimeType: a.mimeType } : {}),
      ...(a?.revision ? { revision: a.revision } : {}),
      ...(a?.unavailable ? { unavailable: true } : {}),
    }));
  }
  if (m.delivery_meta) out.delivery_meta = m.delivery_meta;
  if (m.prompt) out.prompt = formatPromptQuestionSummary(m.prompt);
  if (m.promptResponse) out.prompt_response = formatUserPromptResponse(m);
  return out;
}

function isSentDeliveryAttempt(d) {
  return Boolean(d && (d.status === 'delivered' || d.status === 'displayed'));
}

function resolveActualDeliveryTime(dr, cutoffIso) {
  if (!dr || typeof dr !== 'object') return null;
  const sentTimes = [];
  if (Array.isArray(dr.deliveries)) {
    for (const d of dr.deliveries) {
      if (!isSentDeliveryAttempt(d)) continue;
      if (typeof d.at === 'string' && d.at && (!cutoffIso || d.at <= cutoffIso)) {
        sentTimes.push(d.at);
      }
    }
  }
  if (typeof dr.delivered_at === 'string' && dr.delivered_at && (!cutoffIso || dr.delivered_at <= cutoffIso)) {
    sentTimes.push(dr.delivered_at);
  }
  if (!sentTimes.length) return null;
  sentTimes.sort();
  // Use earliest actual delivery timestamp so later UI read/display metadata updates never churn the delivery key.
  return sentTimes[0];
}

function makeDeliveryKey(dr, ts) {
  const rid = dr?.result_id || dr?.id || 'delivery';
  const rev = dr?.result_revision || 1;
  return `${rid}@${rev}|${ts || ''}`;
}

function makeDeliveryRef(dr) {
  const rid = dr?.result_id || dr?.id || 'delivery';
  const rev = dr?.result_revision || 1;
  return `${rid}@${rev}`;
}

export function computeTaskLightweightSignatures({
  platform,
  room = null,
  roomId,
  tasks = [],
  cutoffSeq,
  cutoffIso,
}) {
  const store = platform.store;
  const resolvedRoom = room || store?.get?.('rooms', roomId) || null;
  const roomLeadId = resolveRoomLeadId(platform, resolvedRoom);
  const targetTaskIdSet = new Set(tasks.map(t => t.id));
  const sessionsByTask = new Map();
  const sessionToTask = new Map();
  const roomSessionIds = new Set();

  if (store?.db) {
    try {
      const sessRows = store.db.prepare(`
        SELECT id, json_extract(data,'$.task_id') AS task_id, updated_at, created_at
        FROM records
        WHERE kind='platform-sessions'
          AND (json_extract(data,'$.origin_room.id')=?
            OR (json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=?))
      `).all(roomId, roomId);
      for (const s of sessRows) {
        if (!s?.id) continue;
        roomSessionIds.add(s.id);
        if (!s.task_id || !targetTaskIdSet.has(s.task_id)) continue;
        sessionToTask.set(s.id, s.task_id);
        let list = sessionsByTask.get(s.task_id);
        if (!list) { list = []; sessionsByTask.set(s.task_id, list); }
        list.push(s);
      }
    } catch {}
  }

  const msgStatsByTask = new Map();
  const ensureMsgStats = tid => {
    let st = msgStatsByTask.get(tid);
    if (!st) {
      st = {
        latest_msg_seq: 0,
        latest_qualifying_msg_seq: 0,
        latest_lead_dispatch_seq: 0,
        linked_seqs: new Set(),
      };
      msgStatsByTask.set(tid, st);
    }
    return st;
  };

  if (store?.db && targetTaskIdSet.size > 0) {
    try {
      const rows = store.db.prepare(`
        SELECT
          rowid AS sequence,
          json_extract(data,'$.senderId') AS sender_id,
          json_extract(data,'$.taskId') AS task_id,
          json_extract(data,'$.forSessionId') AS for_session_id,
          json_extract(data,'$.directed') AS directed,
          json_extract(data,'$.mentions') AS mentions_json,
          json_extract(data,'$.excludeFromContext') AS exclude_from_context,
          (${visibleToUserMessage}) AS is_visible
        FROM records
        WHERE kind='messages'
          AND json_extract(data,'$.roomId')=?
          AND rowid <= ?
          AND (json_extract(data,'$.taskId') IS NOT NULL OR json_extract(data,'$.forSessionId') IS NOT NULL)
        ORDER BY rowid ASC
      `).all(roomId, cutoffSeq);
      for (const row of rows) {
        if (row.exclude_from_context === 1 || row.exclude_from_context === true) continue;
        let tid = null;
        if (row.task_id && targetTaskIdSet.has(row.task_id)) {
          tid = row.task_id;
        } else if (!row.task_id && row.for_session_id && sessionToTask.has(row.for_session_id)) {
          tid = sessionToTask.get(row.for_session_id);
        }
        if (!tid) continue;
        const seq = Number(row.sequence) || 0;
        const st = ensureMsgStats(tid);
        if (seq > st.latest_msg_seq) st.latest_msg_seq = seq;
        st.linked_seqs.add(seq);
        const senderId = row.sender_id || null;
        if (senderId === 'user') continue;
        const isDirected = row.directed === 1 || row.directed === true;
        const isVisible = row.is_visible === 1 || row.is_visible === true;
        let mentions = [];
        if (typeof row.mentions_json === 'string' && row.mentions_json.startsWith('[')) {
          try { mentions = JSON.parse(row.mentions_json); } catch {}
        }
        const hasBotMentions = Array.isArray(mentions) && mentions.some(id => id && id !== 'user' && id !== senderId);
        const isLeadDirected = Boolean(roomLeadId && senderId === roomLeadId && isDirected);
        const isLeadDispatch = Boolean(roomLeadId && senderId === roomLeadId && (isDirected || hasBotMentions));
        if (isLeadDispatch && seq > st.latest_lead_dispatch_seq) {
          st.latest_lead_dispatch_seq = seq;
        }
        if ((isVisible || isLeadDirected) && seq > st.latest_qualifying_msg_seq) {
          st.latest_qualifying_msg_seq = seq;
        }
      }
    } catch {}
  }

  const allDeliveries = (store?.list?.('delivery-results') || []).filter(r => r && r.room_id === roomId);
  const deliveriesByTask = new Map();
  for (const dr of allDeliveries) {
    if (!dr.task_id || !targetTaskIdSet.has(dr.task_id)) continue;
    const actualDeliveredAt = resolveActualDeliveryTime(dr, cutoffIso);
    if (!actualDeliveredAt) continue; // Only actual deliveries (not generated/pending/failed drafts) count as deliveries.
    let list = deliveriesByTask.get(dr.task_id);
    if (!list) { list = []; deliveriesByTask.set(dr.task_id, list); }
    list.push({ record: dr, ts: actualDeliveredAt, key: makeDeliveryKey(dr, actualDeliveredAt), ref: makeDeliveryRef(dr) });
  }

  const taskSignatures = {};
  const linkedSeqsByTask = new Map();
  for (const t of tasks) {
    const goalRev = t.goal_revision || 1;
    const doneSteps = (t.steps || []).filter(s => s && s.status === 'done').map(s => s.id).sort();
    const st = msgStatsByTask.get(t.id) || {
      latest_msg_seq: 0,
      latest_qualifying_msg_seq: 0,
      latest_lead_dispatch_seq: 0,
      linked_seqs: new Set(),
    };
    linkedSeqsByTask.set(t.id, st.linked_seqs);
    const taskDeliveries = deliveriesByTask.get(t.id) || [];
    let latestDeliveryAt = '';
    const deliveryKeys = [];
    const deliveryRefs = [];
    for (const d of taskDeliveries) {
      if (d.ts && d.ts > latestDeliveryAt) latestDeliveryAt = d.ts;
      deliveryKeys.push(d.key);
      deliveryRefs.push(d.ref);
    }
    const sortedDeliveryKeys = [...new Set(deliveryKeys)].sort();
    const sortedDeliveryRefs = [...new Set(deliveryRefs)].sort();
    const hasExecutionEvidence = doneSteps.length > 0
      || sortedDeliveryKeys.length > 0
      || st.latest_qualifying_msg_seq > 0;

    taskSignatures[t.id] = {
      goal_revision: goalRev,
      status: t.status,
      done_steps: doneSteps,
      latest_msg_seq: st.latest_msg_seq,
      latest_qualifying_msg_seq: st.latest_qualifying_msg_seq,
      latest_lead_dispatch_seq: st.latest_lead_dispatch_seq,
      latest_delivery_at: latestDeliveryAt || null,
      delivery_keys: sortedDeliveryKeys,
      delivery_refs: sortedDeliveryRefs,
      has_execution_evidence: hasExecutionEvidence,
    };
  }

  return {
    taskSignatures,
    sessionsByTask,
    deliveriesByTask,
    linkedSeqsByTask,
    roomSessionIds,
    roomLeadId,
  };
}

export function isEvidenceRefCheckedForTask(rawRef, prevSig, linkedSeqs = null) {
  const token = String(rawRef ?? '').trim();
  if (!token || !prevSig) return false;
  const lower = token.toLowerCase();
  const rechecked = Array.isArray(prevSig.rechecked_evidence_refs)
    ? new Set(prevSig.rechecked_evidence_refs.map(r => String(r).trim().toLowerCase()))
    : null;
  if (rechecked && rechecked.has(lower)) return true;
  const seqMatch = token.match(/^#(\d{1,12})$/);
  if (seqMatch) {
    const seq = Number(seqMatch[1]);
    const checkedSeq = Number(prevSig.checked_msg_seq ?? prevSig.latest_msg_seq) || 0;
    if (seq > 0 && seq <= checkedSeq && linkedSeqs && linkedSeqs.has(seq)) {
      return true;
    }
    return false;
  }
  const checkedDeliveryKeys = Array.isArray(prevSig.checked_delivery_keys) ? prevSig.checked_delivery_keys : [];
  for (const dk of checkedDeliveryKeys) {
    const idPart = String(dk).split('|')[0];
    const bareId = idPart.split('@')[0];
    if (lower === idPart.toLowerCase() || lower === bareId.toLowerCase() || lower === String(dk).toLowerCase()) {
      return true;
    }
  }
  return false;
}

export function selectTasksForDirectionCheck({
  candidateTasks = [],
  allRoomTasks = [],
  auditTaskIds = new Set(),
  recheckRequestsByTask = new Map(),
  taskSignatures = {},
  linkedSeqsByTask = new Map(),
  prevDirectionState = null,
  prevOpenConcerns = [],
  activeObjRev = 0,
  prevObjRev = 0,
  objectiveChangedThisRun = false,
  hasPeriodicScopeTrigger = false,
}) {
  const prevSigs = (prevDirectionState?.task_signatures && typeof prevDirectionState.task_signatures === 'object')
    ? prevDirectionState.task_signatures
    : {};
  const openDirByTask = new Map();
  for (const c of prevOpenConcerns) {
    if (c && c.kind === 'direction' && c.task_id) openDirByTask.set(c.task_id, c);
  }

  const objectiveRevisedFromPrior = Boolean(objectiveChangedThisRun && prevObjRev > 0 && activeObjRev > prevObjRev);
  const selectedTasks = [];
  const selectedTaskIds = new Set();

  const detectTaskFactChanges = (cur, prev, { includeAnyLinkedMsg = false } = {}) => {
    if (!cur || !prev) return [];
    const changes = [];
    const prevCheckedSeq = Number(prev.checked_msg_seq ?? prev.latest_msg_seq) || 0;
    const prevDoneSteps = Array.isArray(prev.done_steps) ? [...prev.done_steps].sort() : [];
    const prevDeliveryKeys = Array.isArray(prev.checked_delivery_keys) ? new Set(prev.checked_delivery_keys) : null;
    const hasNewDelivery = prevDeliveryKeys
      ? cur.delivery_keys.some(dk => !prevDeliveryKeys.has(dk))
      : Boolean(cur.latest_delivery_at && cur.latest_delivery_at !== prev.latest_delivery_at);
    if (cur.goal_revision !== prev.goal_revision) changes.push('goal_revision_changed');
    if (cur.status !== prev.status) changes.push('status_changed');
    if (JSON.stringify(cur.done_steps) !== JSON.stringify(prevDoneSteps)) changes.push('done_steps_changed');
    if (hasNewDelivery) changes.push('new_delivery');
    if (cur.latest_qualifying_msg_seq > prevCheckedSeq) changes.push('qualifying_message');
    if (includeAnyLinkedMsg && cur.latest_msg_seq > prevCheckedSeq) changes.push('open_deviation_new_evidence');
    return changes;
  };

  for (const t of candidateTasks) {
    const cur = taskSignatures[t.id];
    if (!cur) continue;
    const prev = prevSigs[t.id] || null;
    const openDir = openDirByTask.get(t.id) || null;
    const isFinalAudit = auditTaskIds.has(t.id);
    const recheckReq = recheckRequestsByTask.get(t.id) || null;
    const linkedSeqs = linkedSeqsByTask.get(t.id) || null;
    const reasons = [];
    let extraEvidenceRefs = [];

    if (isFinalAudit) {
      reasons.push('normal_completion_audit');
    }

    if (recheckReq) {
      const requestedRefs = Array.isArray(recheckReq.evidence_refs) ? recheckReq.evidence_refs : [];
      const uncheckedRefs = prev
        ? requestedRefs.filter(r => !isEvidenceRefCheckedForTask(r, prev, linkedSeqs))
        : requestedRefs;
      if (uncheckedRefs.length > 0 || (!prev && requestedRefs.length === 0)) {
        reasons.push('direction_recheck');
        extraEvidenceRefs = uncheckedRefs;
      }
    }

    if (hasPeriodicScopeTrigger && t.intent === 'execute' && activeObjRev > 0) {
      const prevCheckedObjRev = prev
        ? Number(prev.checked_objective_revision ?? prevDirectionState?.checked_objective_revision ?? 0)
        : 0;
      if (objectiveRevisedFromPrior || (prev != null && activeObjRev > prevCheckedObjRev)) {
        reasons.push('objective_revised');
      }
    }

    if (hasPeriodicScopeTrigger) {
      if (!prev) {
        if (cur.has_execution_evidence) reasons.push('first_execution_evidence');
      } else {
        reasons.push(...detectTaskFactChanges(cur, prev, { includeAnyLinkedMsg: Boolean(openDir) }));
      }
    }

    if (reasons.length > 0) {
      selectedTaskIds.add(t.id);
      selectedTasks.push({
        task: t,
        reasons,
        isFinalAudit,
        extraEvidenceRefs,
      });
    }
  }

  // Carry forward valid undelivered `correct` judgments from ledger into scheduling & unhandled-correction check
  // ONLY when no fresh task facts (done_steps, status, deliveries, messages), task revision, or user objective revision invalidated them.
  const carriedLedgerCorrections = [];
  const taskById = new Map(allRoomTasks.map(t => [t.id, t]));
  for (const [tid, c] of openDirByTask.entries()) {
    if (selectedTaskIds.has(tid)) continue;
    if (c.verdict !== 'correct' || c.advice_sent !== false) continue;
    const liveTask = taskById.get(tid);
    if (!liveTask || liveTask.status === 'cancelled') continue;
    if (c.goal_revision != null && (liveTask.goal_revision || 1) !== c.goal_revision) continue;
    if (c.objective_revision != null && activeObjRev > 0 && c.objective_revision !== activeObjRev) continue;
    const curSig = taskSignatures[tid] || null;
    const prevSig = prevSigs[tid] || null;
    if (curSig && prevSig && detectTaskFactChanges(curSig, prevSig, { includeAnyLinkedMsg: true }).length > 0) {
      continue; // Fresh facts exist (e.g., withdrawn done_steps or new delivery): do not inherit stale correction!
    }
    carriedLedgerCorrections.push({
      task_id: tid,
      goal_revision: liveTask.goal_revision || 1,
      objective_revision: activeObjRev || c.objective_revision || 0,
      objective_match: 'matched',
      matched_objective_refs: [],
      real_path: c.real_path || '',
      gap: c.summary || '',
      evidence_refs: Array.isArray(c.evidence_refs) ? c.evidence_refs : [],
      problem_key: c.problem_key || `dir:${tid.slice(0, 8)}`,
      verdict: 'correct',
      carried_from_ledger: true,
    });
  }

  return { selectedTasks, selectedTaskIds, carriedLedgerCorrections };
}

export function collectTaskDirectionEvidence({
  platform,
  roomId,
  selectedTasks = [],
  sessionsByTask = new Map(),
  deliveriesByTask = new Map(),
  roomSessionIds = new Set(),
  prevDirectionState = null,
  ledger,
  cutoffSeq,
  cutoffIso,
}) {
  const store = platform.store;
  const dataRoot = platform.dataRoot || null;
  const taskOutcomes = (ledger?.task_outcomes && typeof ledger.task_outcomes === 'object') ? ledger.task_outcomes : {};
  const stepOutcomes = (ledger?.step_outcomes && typeof ledger.step_outcomes === 'object') ? ledger.step_outcomes : {};
  const openConcerns = normalizeOpenConcerns(ledger?.open_concerns || [], cutoffIso);
  const prevSigs = (prevDirectionState?.task_signatures && typeof prevDirectionState.task_signatures === 'object')
    ? prevDirectionState.task_signatures
    : {};

  const formatSameRevOutcome = (rec, goalRev) => {
    if (!rec || typeof rec !== 'object') return 'unknown';
    if (rec.goal_revision != null && rec.goal_revision !== goalRev) return 'unknown';
    return {
      outcome: rec.outcome || null,
      source: rec.source || null,
      at: rec.at || 'unknown',
      goal_revision: rec.goal_revision ?? goalRev,
    };
  };

  const bySeqStmt = store?.db
    ? store.db.prepare(`SELECT rowid AS sequence, data FROM records WHERE kind='messages' AND json_extract(data,'$.roomId')=? AND rowid=?`)
    : null;
  const byIdStmt = store?.db
    ? store.db.prepare(`SELECT rowid AS sequence, data FROM records WHERE kind='messages' AND id=?`)
    : null;

  const taskEvidenceList = [];
  const resolvedExtraRefsByTask = new Map();

  for (const sel of selectedTasks) {
    const t = sel.task;
    const isFinalAudit = Boolean(sel.isFinalAudit);
    const extraEvidenceRefs = Array.isArray(sel.extraEvidenceRefs) ? sel.extraEvidenceRefs : [];
    const resolvedExtraRefs = [];
    const goalRev = t.goal_revision || 1;
    const prevSig = prevSigs[t.id] || null;
    // Per-task incremental cursor: messages strictly after checked_msg_seq up to cutoffSeq;
    // start from earliest traceable original (0) when no cursor exists; never limit final audits.
    const afterSeq = isFinalAudit
      ? 0
      : (Number(prevSig?.checked_msg_seq ?? prevSig?.latest_msg_seq) || 0);
    const taskSessions = sessionsByTask.get(t.id) || [];
    const taskSessionIdSet = new Set(taskSessions.map(s => s.id));

    const windowRecords = [];
    const seenSeqs = new Set();
    const seenMsgIds = new Set();

    if (store?.db) {
      try {
        const rows = store.db.prepare(`
          SELECT rowid AS sequence, created_at, data FROM records
          WHERE kind='messages'
            AND json_extract(data,'$.roomId')=?
            AND rowid > ?
            AND rowid <= ?
            AND (json_extract(data,'$.taskId')=? OR json_extract(data,'$.forSessionId') IS NOT NULL)
          ORDER BY rowid ASC
        `).all(roomId, afterSeq, cutoffSeq, t.id);
        for (const row of rows) {
          let m;
          try { m = JSON.parse(row.data); } catch { continue; }
          if (!m || m.excludeFromContext) continue;
          const directlyLinked = m.taskId === t.id || (!m.taskId && m.forSessionId && taskSessionIdSet.has(m.forSessionId));
          if (!directlyLinked) continue;
          const seq = Number(row.sequence) || 0;
          seenSeqs.add(seq);
          if (m.id) seenMsgIds.add(m.id);
          windowRecords.push(formatEvidenceRecord(row, m, platform, dataRoot, { cutoffIso, roomSessionIds }));
        }
      } catch {}
    }

    // Deduplicate actual deliveries by time and ID; final audits include all actual deliveries up to cutoff.
    const taskDeliveriesAll = deliveriesByTask.get(t.id) || [];
    const prevDeliveryKeys = (!isFinalAudit && Array.isArray(prevSig?.checked_delivery_keys))
      ? new Set(prevSig.checked_delivery_keys)
      : null;
    const deliveriesInRange = [];
    const seenDeliveryKeys = new Set();
    for (const d of taskDeliveriesAll) {
      const dr = d.record;
      const include = isFinalAudit
        || (prevDeliveryKeys
          ? !prevDeliveryKeys.has(d.key)
          : (!prevSig?.latest_delivery_at || !d.ts || d.ts > prevSig.latest_delivery_at));
      if (!include) continue;
      seenDeliveryKeys.add(d.key);
      deliveriesInRange.push({
        result_id: dr.result_id,
        revision: dr.result_revision || 1,
        goal_revision: dr.goal_revision ?? null,
        title: dr.title || '',
        summary: dr.summary || '',
        ...(dr.evaluation_summary ? { evaluation_summary: dr.evaluation_summary } : {}),
        ...(dr.known_limitations ? { known_limitations: dr.known_limitations } : {}),
        ...(Array.isArray(dr.unverified_items) && dr.unverified_items.length ? { unverified_items: dr.unverified_items } : {}),
        ...(Array.isArray(dr.artifacts) && dr.artifacts.length ? { artifacts: dr.artifacts } : {}),
        delivered_at: d.ts || null,
      });
    }

    // Resolve raw evidence referenced by unresolved direction concerns OR on-demand direction_recheck triggers
    // (raw originals ONLY — never pass old supervisory verdicts into Stage 2!).
    const carriedRecords = [];
    const carriedDeliveries = [];
    const taskConcerns = openConcerns.filter(c => c.kind === 'direction' && c.task_id === t.id);
    const concernRefSet = new Set(taskConcerns.flatMap(c => c.evidence_refs || []));
    const extraRefSet = new Set(extraEvidenceRefs);
    const refTokens = [...new Set([...(!isFinalAudit ? [...concernRefSet] : []), ...extraRefSet])];

    if (refTokens.length > 0 && store?.db && bySeqStmt && byIdStmt) {
      for (const token of refTokens) {
        const isExplicitRecheckRef = extraRefSet.has(token);
        const seqMatch = token.match(/^#(\d{1,12})$/);
        let row = null;
        if (seqMatch) {
          const seq = Number(seqMatch[1]);
          if (seq <= cutoffSeq && seenSeqs.has(seq)) {
            if (isExplicitRecheckRef) resolvedExtraRefs.push(token);
            continue;
          }
          if (seq <= cutoffSeq) {
            try { row = bySeqStmt.get(roomId, seq); } catch {}
          }
        } else {
          if (seenMsgIds.has(token)) {
            if (isExplicitRecheckRef) resolvedExtraRefs.push(token);
            continue;
          }
          try {
            const candidate = byIdStmt.get(token);
            if (candidate && Number(candidate.sequence) <= cutoffSeq) {
              if (seenSeqs.has(Number(candidate.sequence))) {
                if (isExplicitRecheckRef) resolvedExtraRefs.push(token);
                continue;
              }
              row = candidate;
            }
          } catch {}
        }
        if (row) {
          try {
            const m = JSON.parse(row.data);
            const linksTaskSession = Boolean(
              taskSessionIdSet.size > 0 && (
                (m.forSessionId && taskSessionIdSet.has(m.forSessionId))
                || extractReferencedSessionIds(m, taskSessionIdSet).length > 0
              ),
            );
            const allowedTaskLink = !m.taskId || m.taskId === t.id || (isExplicitRecheckRef && linksTaskSession);
            if (m && m.roomId === roomId && !m.excludeFromContext && allowedTaskLink) {
              const seq = Number(row.sequence) || 0;
              seenSeqs.add(seq);
              if (m.id) seenMsgIds.add(m.id);
              carriedRecords.push(formatEvidenceRecord(row, m, platform, dataRoot, { cutoffIso, roomSessionIds }));
              if (isExplicitRecheckRef) resolvedExtraRefs.push(token);
            }
          } catch {}
          continue;
        }
        // Check actual delivery-results match
        const tokenLower = token.toLowerCase();
        let matchedDelivery = false;
        for (const d of taskDeliveriesAll) {
          const dr = d.record;
          if (
            dr.result_id === token
            || dr.id === token
            || d.ref.toLowerCase() === tokenLower
            || d.key.toLowerCase() === tokenLower
          ) {
            matchedDelivery = true;
            if (!seenDeliveryKeys.has(d.key)) {
              seenDeliveryKeys.add(d.key);
              carriedDeliveries.push({
                result_id: dr.result_id,
                revision: dr.result_revision || 1,
                title: dr.title || '',
                summary: dr.summary || '',
                ...(dr.known_limitations ? { known_limitations: dr.known_limitations } : {}),
                ...(Array.isArray(dr.unverified_items) && dr.unverified_items.length ? { unverified_items: dr.unverified_items } : {}),
                delivered_at: d.ts || null,
              });
            }
          }
        }
        if (matchedDelivery && isExplicitRecheckRef) resolvedExtraRefs.push(token);
      }
      carriedRecords.sort((a, b) => a.seq - b.seq);
    }
    const resolvedExtraSet = new Set(resolvedExtraRefs.map(r => String(r).toLowerCase()));
    const unresolvedExtraRefs = extraEvidenceRefs.filter(r => !resolvedExtraSet.has(String(r).toLowerCase()));
    if (resolvedExtraRefs.length) {
      resolvedExtraRefsByTask.set(t.id, [...new Set(resolvedExtraRefs)]);
    }

    // Read-only handles for sessions directly bound to this task up to cutoff (NO utilization / bot busyness!).
    const linkedSessionRefs = taskSessions
      .filter(s => !s.created_at || s.created_at <= cutoffIso)
      .slice(-8)
      .map(s => ({ kind: 'session', id: s.id }));

    const stepsView = (t.steps || []).map(s => ({
      id: s.id,
      title: s.title,
      status: s.status,
      last_outcome: formatSameRevOutcome(stepOutcomes[`${t.id}:${s.id}`], goalRev),
    }));
    const lastTaskOutcome = formatSameRevOutcome(taskOutcomes[t.id], goalRev);

    let recordsPayload = { records: windowRecords };
    const recordsLen = JSON.stringify(windowRecords).length;
    if (recordsLen > MAX_INLINE_EVIDENCE_CHARS && dataRoot) {
      const fullEvText = windowRecords.map(r => JSON.stringify(r)).join('\n');
      const sp = spillTextToDisk(dataRoot, `sup-task-ev-${t.id.slice(0, 8)}-${cutoffSeq}.jsonl`, fullEvText);
      if (sp) {
        recordsPayload = {
          records_file: {
            file_path: sp.filePath,
            total_records: windowRecords.length,
            total_chars: sp.totalChars,
            total_lines: sp.totalLines,
            note: '任务直接关联记录已完整落盘（每行一条 JSON），请用 read 工具查阅任意区段，绝不遗漏。',
          },
        };
      }
    }

    taskEvidenceList.push({
      task_id: t.id,
      title: t.title,
      status: t.status,
      goal_revision: goalRev,
      steps: stepsView,
      last_task_outcome: lastTaskOutcome,
      is_final_audit: isFinalAudit,
      ...(Array.isArray(sel.reasons) && sel.reasons.length ? { check_reasons: sel.reasons } : {}),
      ...recordsPayload,
      ...(carriedRecords.length ? { carried_evidence_records: carriedRecords } : {}),
      ...(unresolvedExtraRefs.length ? { unresolved_requested_evidence_refs: unresolvedExtraRefs } : {}),
      ...(deliveriesInRange.length ? { deliveries: deliveriesInRange } : {}),
      ...(carriedDeliveries.length ? { carried_deliveries: carriedDeliveries } : {}),
      ...(linkedSessionRefs.length ? { linked_session_refs: linkedSessionRefs } : {}),
    });
  }

  return { taskEvidenceList, resolvedExtraRefsByTask };
}

function normalizeDirectionCheckResults(parsed, targetTasks) {
  if (!parsed || typeof parsed !== 'object') return null;
  const targetById = new Map(targetTasks.map(t => [t.id, t]));
  const resolveId = raw => {
    if (!raw) return null;
    const clean = String(raw).trim();
    if (targetById.has(clean)) return clean;
    const lower = clean.toLowerCase();
    const matches = [...targetById.keys()].filter(id => id.toLowerCase().startsWith(lower));
    return matches.length === 1 ? matches[0] : null;
  };

  let rawChecks = null;
  if (Array.isArray(parsed.task_checks)) {
    rawChecks = parsed.task_checks;
  } else if (parsed.objective_check && typeof parsed.objective_check === 'object' && targetTasks.length === 1) {
    rawChecks = [{ ...parsed.objective_check, task_id: targetTasks[0].id }];
  } else if (typeof parsed.verdict === 'string' && targetTasks.length === 1) {
    rawChecks = [{ ...parsed, task_id: targetTasks[0].id }];
  }
  if (!rawChecks) return null;

  const byTaskId = new Map();
  for (const item of rawChecks) {
    if (!item || typeof item !== 'object') return null;
    const hasExplicitTaskId = typeof item.task_id === 'string' && item.task_id.trim().length > 0;
    const tid = hasExplicitTaskId
      ? resolveId(item.task_id)
      : (targetTasks.length === 1 ? targetTasks[0].id : null);
    if (!tid || !targetById.has(tid)) return null;
    const verdict = typeof item.verdict === 'string' ? item.verdict.trim().toLowerCase() : '';
    if (!VALID_DIRECTION_VERDICTS.has(verdict)) return null;
    const realPath = typeof item.real_path === 'string' ? item.real_path.trim() : '';
    const gap = typeof item.gap === 'string' && item.gap.trim()
      ? item.gap.trim()
      : (typeof item.match === 'string' ? item.match.trim() : '');
    // Reject bare `{"verdict":"ok"}` stubs with empty real_path/gap so truncated responses can never wipe open concerns!
    if (!realPath || !gap) return null;
    const evidenceRefs = Array.isArray(item.evidence_refs)
      ? [...new Set(item.evidence_refs.map(r => String(r ?? '').trim()).filter(Boolean))]
      : [];
    const matchedObjectiveRefs = Array.isArray(item.matched_objective_refs)
      ? [...new Set(item.matched_objective_refs.map(r => String(r ?? '').trim()).filter(Boolean))]
      : [];
    const objectiveMatch = item.objective_match === 'unknown' ? 'unknown' : 'matched';
    const rawKey = typeof item.problem_key === 'string' && item.problem_key.trim() ? item.problem_key.trim().slice(0, 80) : null;
    const problemKey = rawKey || (verdict !== 'ok' ? `dir:${tid.slice(0, 8)}` : null);
    byTaskId.set(tid, {
      task_id: tid,
      goal_revision: targetById.get(tid).goal_revision || 1,
      objective_match: objectiveMatch,
      matched_objective_refs: matchedObjectiveRefs,
      real_path: realPath,
      gap,
      evidence_refs: evidenceRefs,
      problem_key: problemKey,
      verdict,
    });
  }

  // Every target task MUST receive a valid direction verdict; missing verdicts count as check failure.
  if (byTaskId.size !== targetTasks.length) return null;
  return byTaskId;
}

export async function runDirectionCheck({
  runtime,
  model,
  roomId,
  userObjective,
  userSources,
  taskEvidenceList,
  targetTasks,
  snapshotAtIso,
  controller,
  runId,
  isAutonomousRun,
  autoLeaseId = null,
}) {
  const usage = { totalTokens: 0, hasTokens: false, totalCostUsd: 0, hasCost: false, costUnknown: false };
  if (!targetTasks.length) {
    return { ok: true, checksByTaskId: new Map(), usage };
  }

  const allObjectiveRefs = (userObjective?.objectives || []).flatMap(o => (Array.isArray(o.refs) ? o.refs : []));
  const citedUserSources = resolveCitedUserSources(userSources, allObjectiveRefs);

  // textMessage serializes in insertion order. Keep the current objective and its
  // sources ahead of per-check evidence and time without carrying over a prior turn.
  const inputPayload = {
    type: 'tension_supervisor_direction_check',
    room_id: roomId,
    room_read_handle: { ref: { kind: 'room', id: roomId } },
    user_objective: userObjective?.objectives || [],
    cited_user_sources: citedUserSources,
    tasks_for_direction_check: taskEvidenceList,
    snapshot_at: snapshotAtIso,
  };

  try {
    const auxResult = await runAuxModelWithTools({
      runtime,
      model,
      systemPrompt: DIRECTION_CHECK_SYSTEM_PROMPT,
      messages: [textMessage(inputPayload, Date.now())],
      roomId,
      actor: { kind: 'platform', id: 'platform' },
      allowReadOnlyEngine: true,
      readOnlyMode: true,
      maxSteps: 12,
      checkpointInterval: 6,
      streamOptions: {
        signal: controller.signal,
        cacheSessionId: `tension-supervisor-dir:${roomId}`,
        usageContext: {
          purpose: isAutonomousRun ? 'tension_supervisor' : 'tension_supervisor_hub',
          botId: 'platform-supervisor',
          roomId,
          sessionId: `tension-supervisor-dir:${roomId}`,
          runId,
          stage: 'direction_check',
          chargeAccount: 'host',
          ...(autoLeaseId ? { hostUsageId: autoLeaseId } : {}),
          submittedBy: { kind: 'platform', id: 'platform' },
        },
      },
      enableTools: true,
    });

    if (Number.isSafeInteger(auxResult?.totalTokens)) {
      usage.totalTokens = auxResult.totalTokens;
      usage.hasTokens = true;
    } else if (Number.isSafeInteger(auxResult?.message?.usage?.totalTokens)) {
      usage.totalTokens = auxResult.message.usage.totalTokens;
      usage.hasTokens = true;
    }
    const rawCost = auxResult?.totalCostUsd !== undefined
      ? auxResult.totalCostUsd
      : (auxResult?.message?.usage?.cost?.total ?? auxResult?.message?.usage?.cost ?? null);
    if (rawCost !== null && rawCost !== undefined && Number.isFinite(Number(rawCost)) && Number(rawCost) >= 0) {
      usage.totalCostUsd = Number(rawCost);
      usage.hasCost = true;
    }
    if (auxResult?.costUnknown || !usage.hasCost) usage.costUnknown = true;

    if (controller.signal.aborted || auxResult?.aborted || auxResult?.budgetStopped) {
      return {
        ok: false,
        aborted: Boolean(controller.signal.aborted || auxResult?.aborted),
        error: auxResult?.budgetStopped || 'aborted',
        usage,
      };
    }

    const parsed = extractJsonObject(auxResult?.text || '');
    const checksByTaskId = normalizeDirectionCheckResults(parsed, targetTasks);
    if (!checksByTaskId) {
      return { ok: false, aborted: false, error: 'invalid_direction_check_output', usage };
    }
    return { ok: true, checksByTaskId, usage };
  } catch (err) {
    if (err?.partialUsage) {
      if (Number.isSafeInteger(err.partialUsage.totalTokens)) {
        usage.totalTokens += err.partialUsage.totalTokens;
        usage.hasTokens = true;
      }
      if (typeof err.partialUsage.totalCostUsd === 'number' && Number.isFinite(err.partialUsage.totalCostUsd)) {
        usage.totalCostUsd += err.partialUsage.totalCostUsd;
        usage.hasCost = true;
      }
      if (err.partialUsage.costUnknown) usage.costUnknown = true;
    }
    return { ok: false, aborted: Boolean(controller.signal.aborted), error: err?.message || String(err), usage };
  }
}

export function adviceAddressesDirectionCheck(deliveredAdvice, checkOrConcern) {
  if (!deliveredAdvice || !checkOrConcern) return false;
  if (deliveredAdvice.is_direction !== true) return false;
  if (!deliveredAdvice.task_id || deliveredAdvice.task_id !== checkOrConcern.task_id) return false;
  const targetKey = typeof checkOrConcern.problem_key === 'string' ? checkOrConcern.problem_key.trim().toLowerCase() : '';
  if (!targetKey) return true;
  const advisedKey = typeof deliveredAdvice.problem_key === 'string' ? deliveredAdvice.problem_key.trim().toLowerCase() : '';
  return Boolean(advisedKey && advisedKey === targetKey);
}

export function buildRelevantAdviceSig({
  kind = 'dispatch',
  sig = null,
  objectiveRevision = 0,
  evidenceRefs = [],
  assignmentSig = null,
} = {}) {
  const base = {
    k: kind === 'direction' ? 'dir' : 'disp',
    g: sig?.goal_revision ?? null,
    st: sig?.status ?? null,
    ds: Array.isArray(sig?.done_steps) ? [...sig.done_steps].sort() : [],
    dk: Array.isArray(sig?.delivery_keys) ? [...sig.delivery_keys].sort() : [],
    or: Number(objectiveRevision) || 0,
  };
  if (kind === 'direction') {
    base.ev = [...new Set((evidenceRefs || []).map(r => String(r ?? '').trim().toLowerCase()).filter(Boolean))].sort();
  } else if (assignmentSig != null) {
    base.as = assignmentSig;
  }
  return JSON.stringify(base);
}

export function mergeOpenConcerns({
  prevConcerns,
  directionChecks = null,
  schedulerOpenConcerns = undefined,
  schedulerResolvedConcerns = undefined,
  recentlyClosedConcerns = [],
  deliveredAdvice = null,
  taskSignatures = {},
  roomTasksById = new Map(),
  objectiveRevision = 0,
  nowIso,
}) {
  const normalizedPrev = normalizeOpenConcerns(prevConcerns, nowIso);
  const autoResolved = [];
  const closedGeneral = [];

  const resolveTaskIdInMap = rawTid => {
    if (typeof rawTid !== 'string' || !rawTid.trim()) return null;
    const clean = rawTid.trim();
    if (roomTasksById.has(clean)) return clean;
    const lower = clean.toLowerCase();
    const matches = [...roomTasksById.keys()].filter(id => id.toLowerCase().startsWith(lower));
    return matches.length === 1 ? matches[0] : null;
  };

  // 1. Preserve & update direction concerns (maintained exclusively by independent direction checks).
  const directionByTask = new Map();
  for (const item of normalizedPrev) {
    if (item.kind !== 'direction') continue;
    if (item.task_id) {
      const lt = roomTasksById.get(item.task_id);
      if (!lt || lt.status === 'cancelled') continue;
    }
    directionByTask.set(item.task_id || `key:${item.problem_key || item.summary}`, { ...item });
  }

  const freshCheckedIds = new Set();
  if (directionChecks && directionChecks.size > 0) {
    for (const [tid, check] of directionChecks.entries()) {
      if (check?.carried_from_ledger) continue;
      freshCheckedIds.add(tid);
      const prev = directionByTask.get(tid) || null;
      if (check.verdict === 'ok') {
        if (prev) {
          autoResolved.push({
            id: prev.id,
            kind: 'direction',
            task_id: prev.task_id,
            goal_revision: prev.goal_revision,
            problem_key: prev.problem_key,
            text: `[方向核对通过] ${prev.summary || prev.problem_key || tid.slice(0, 8)}`,
            closed_at: nowIso,
            at: nowIso,
          });
          directionByTask.delete(tid);
        }
        continue;
      }
      const mergedEvidence = [...new Set([...(prev?.evidence_refs || []), ...(check.evidence_refs || [])])];
      const advisedNow = adviceAddressesDirectionCheck(deliveredAdvice, check);
      const sig = taskSignatures[tid] || null;
      const factSig = buildRelevantAdviceSig({
        kind: 'direction',
        sig,
        objectiveRevision,
        evidenceRefs: mergedEvidence,
      });
      const unchangedAlreadyAdvised = Boolean(
        !advisedNow
        && prev
        && prev.advice_sent === true
        && prev.verdict === 'correct'
        && prev.problem_key === check.problem_key
        && prev.last_advised_sig
        && prev.last_advised_sig === factSig,
      );
      const resolvedKey = check.problem_key || prev?.problem_key || `dir:${tid.slice(0, 8)}`;
      directionByTask.set(tid, {
        id: prev?.id || `dir:${tid}:${resolvedKey}`,
        kind: 'direction',
        task_id: tid,
        goal_revision: check.goal_revision,
        problem_key: resolvedKey,
        verdict: check.verdict,
        summary: check.gap || prev?.summary || '',
        real_path: check.real_path || prev?.real_path || null,
        evidence_refs: mergedEvidence,
        objective_revision: objectiveRevision || prev?.objective_revision || 0,
        advice_sent: check.verdict === 'wait'
          ? true
          : (advisedNow || unchangedAlreadyAdvised),
        last_advised_at: advisedNow ? nowIso : (prev?.last_advised_at || null),
        last_advised_sig: advisedNow ? factSig : (prev?.last_advised_sig || null),
        last_advised_done_steps: advisedNow ? (sig?.done_steps || []) : (prev?.last_advised_done_steps || []),
        last_advised_status: advisedNow ? (sig?.status || null) : (prev?.last_advised_status || null),
        last_advised_msg_seq: advisedNow ? (sig?.latest_msg_seq || 0) : (prev?.last_advised_msg_seq || 0),
        created_at: prev?.created_at || nowIso,
        updated_at: nowIso,
      });
    }
  }

  // If Stage 3 delivered a direction correction that was carried from ledger (not freshly re-checked in Stage 2),
  // mark that existing direction concern as advice_sent cleanly!
  if (deliveredAdvice?.task_id && !freshCheckedIds.has(deliveredAdvice.task_id) && directionByTask.has(deliveredAdvice.task_id)) {
    const prev = directionByTask.get(deliveredAdvice.task_id);
    if (adviceAddressesDirectionCheck(deliveredAdvice, prev)) {
      const sig = taskSignatures[deliveredAdvice.task_id] || null;
      const factSig = deliveredAdvice.fact_sig || buildRelevantAdviceSig({
        kind: 'direction',
        sig,
        objectiveRevision,
        evidenceRefs: prev.evidence_refs || [],
      });
      directionByTask.set(deliveredAdvice.task_id, {
        ...prev,
        advice_sent: true,
        last_advised_at: nowIso,
        last_advised_sig: factSig || prev.last_advised_sig,
        last_advised_done_steps: sig?.done_steps || prev.last_advised_done_steps || [],
        last_advised_status: sig?.status || prev.last_advised_status || null,
        last_advised_msg_seq: sig?.latest_msg_seq || prev.last_advised_msg_seq || 0,
        updated_at: nowIso,
      });
    }
  }

  // 2. General (scheduling/resource) concerns: incremental update by identity; omission AND empty list preserve open items;
  // retire entries whose task was cancelled or whose goal_revision advanced.
  const generalById = new Map();
  for (const item of normalizedPrev) {
    if (item.kind !== 'general') continue;
    if (item.task_id) {
      const lt = roomTasksById.get(item.task_id);
      if (!lt || lt.status === 'cancelled') continue;
      if (item.goal_revision != null && (lt.goal_revision || 1) > item.goal_revision) continue;
    }
    generalById.set(item.id, { ...item });
  }

  const findOpenGeneral = ({ id, problemKey, taskId }) => {
    if (id && generalById.has(id)) return generalById.get(id);
    if (!problemKey) return null;
    const lowerKey = problemKey.toLowerCase();
    const candidates = [...generalById.values()].filter(g => {
      if (!g.problem_key || g.problem_key.toLowerCase() !== lowerKey) return false;
      if (taskId) return g.task_id === taskId;
      return true;
    });
    if (candidates.length === 1) return candidates[0];
    if (taskId === null) {
      const roomScoped = candidates.filter(g => g.task_id === null);
      if (roomScoped.length === 1) return roomScoped[0];
    }
    return null;
  };

  // 2a. Close existing open general concerns ONLY when original identity AND resolution evidence are provided.
  const closedIdsThisTurn = new Set();
  if (Array.isArray(schedulerResolvedConcerns)) {
    for (const rc of schedulerResolvedConcerns) {
      if (!rc || typeof rc !== 'object' || Array.isArray(rc)) continue;
      const rcId = typeof rc.id === 'string' && rc.id.trim() ? rc.id.trim() : null;
      const rcKey = typeof rc.problem_key === 'string' && rc.problem_key.trim() ? rc.problem_key.trim().slice(0, 80) : null;
      if (!rcId && !rcKey) continue;
      const rcTaskId = rc.task_id ? resolveTaskIdInMap(rc.task_id) : undefined;
      const evidenceRefs = Array.isArray(rc.evidence_refs)
        ? [...new Set(rc.evidence_refs.map(r => String(r ?? '').trim()).filter(Boolean))]
        : [];
      const rawEvidenceText = typeof rc.evidence === 'string' && rc.evidence.trim()
        ? rc.evidence.trim()
        : (typeof rc.resolution_evidence === 'string' && rc.resolution_evidence.trim() ? rc.resolution_evidence.trim() : '');
      if (evidenceRefs.length === 0 && !rawEvidenceText) continue;
      const target = findOpenGeneral({ id: rcId, problemKey: rcKey, taskId: rcTaskId });
      if (!target) continue; // Duplicate closure or unknown/direction item is strictly ignored!
      generalById.delete(target.id);
      closedIdsThisTurn.add(target.id);
      const reason = typeof rc.reason === 'string' && rc.reason.trim() ? rc.reason.trim().slice(0, 300) : '';
      closedGeneral.push({
        id: target.id,
        kind: 'general',
        task_id: target.task_id,
        goal_revision: target.goal_revision,
        problem_key: target.problem_key,
        summary: target.summary,
        prior_evidence_refs: Array.isArray(target.evidence_refs) ? target.evidence_refs : [],
        resolution_evidence: evidenceRefs.length ? evidenceRefs : [rawEvidenceText],
        ...(reason ? { reason } : {}),
        closed_at: nowIso,
        at: nowIso,
      });
    }
  }

  // Index recently closed general concerns so reopening requires genuine new counterevidence (prevents repeated open/close/archive loops).
  const recentClosedPool = [
    ...(Array.isArray(recentlyClosedConcerns) ? recentlyClosedConcerns : []),
    ...closedGeneral,
  ].filter(c => c && typeof c === 'object' && c.kind === 'general');
  const findRecentlyClosedMatch = ({ id, problemKey, taskId }) => {
    for (let i = recentClosedPool.length - 1; i >= 0; i--) {
      const c = recentClosedPool[i];
      if (id && c.id === id) return c;
      if (problemKey && c.problem_key && c.problem_key.toLowerCase() === problemKey.toLowerCase()) {
        if ((taskId || null) === (c.task_id || null)) return c;
      }
    }
    return null;
  };

  // 2b. Incremental upsert for general concerns (omission AND [] preserve open items; new counterevidence can reopen!).
  if (Array.isArray(schedulerOpenConcerns) && schedulerOpenConcerns.length > 0) {
    for (const raw of schedulerOpenConcerns) {
      if (!raw) continue;
      let rawId = null;
      let rawKey = null;
      let rawTid = null;
      let summary = '';
      let evidenceRefs = [];
      if (typeof raw === 'string') {
        summary = raw.trim();
      } else if (typeof raw === 'object' && !Array.isArray(raw)) {
        if (raw.kind === 'direction') continue; // Independent direction checks own direction concerns.
        rawId = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 120) : null;
        rawKey = typeof raw.problem_key === 'string' && raw.problem_key.trim() ? raw.problem_key.trim().slice(0, 80) : null;
        rawTid = typeof raw.task_id === 'string' && raw.task_id.trim() ? raw.task_id.trim() : null;
        summary = typeof raw.summary === 'string' && raw.summary.trim()
          ? raw.summary.trim()
          : (typeof raw.text === 'string' ? raw.text.trim() : '');
        evidenceRefs = Array.isArray(raw.evidence_refs)
          ? [...new Set(raw.evidence_refs.map(r => String(r ?? '').trim()).filter(Boolean))]
          : [];
      }
      if (!summary) continue;
      if (rawId && closedIdsThisTurn.has(rawId)) continue;

      const resolvedTid = rawTid ? resolveTaskIdInMap(rawTid) : null;
      const existing = findOpenGeneral({ id: rawId, problemKey: rawKey, taskId: rawTid ? resolvedTid : undefined });
      if (existing) {
        // Preserve fixed creation identity (id, kind, task_id, goal_revision, problem_key, created_at).
        generalById.set(existing.id, {
          ...existing,
          summary,
          evidence_refs: [...new Set([...(existing.evidence_refs || []), ...evidenceRefs])],
          updated_at: nowIso,
        });
        continue;
      }

      // Creating a new open general concern (or reopening a previously closed concern ONLY with new counterevidence).
      let boundTask = null;
      if (rawTid) {
        if (!resolvedTid) continue;
        boundTask = roomTasksById.get(resolvedTid) || null;
        if (!boundTask || boundTask.status === 'cancelled') continue;
      }
      if (resolvedTid && directionByTask.has(resolvedTid) && rawKey
        && directionByTask.get(resolvedTid).problem_key?.toLowerCase() === rawKey.toLowerCase()) {
        continue;
      }
      const prevClosed = findRecentlyClosedMatch({ id: rawId, problemKey: rawKey, taskId: resolvedTid });
      if (prevClosed) {
        const seenRefs = new Set([
          ...(Array.isArray(prevClosed.prior_evidence_refs) ? prevClosed.prior_evidence_refs : []),
          ...(Array.isArray(prevClosed.resolution_evidence) ? prevClosed.resolution_evidence : []),
        ].map(r => String(r).trim().toLowerCase()));
        const hasNewCounterevidence = evidenceRefs.some(r => !seenRefs.has(r.toLowerCase()));
        if (!hasNewCounterevidence) continue; // Ignore duplicate reopen without new counterevidence!
      }
      const fixedId = `gc_${randomUUID().slice(0, 8)}`;
      const fixedKey = rawKey || prevClosed?.problem_key || fixedId;
      generalById.set(fixedId, {
        id: fixedId,
        kind: 'general',
        task_id: resolvedTid,
        goal_revision: boundTask ? (boundTask.goal_revision || 1) : null,
        problem_key: fixedKey,
        ...(prevClosed?.id ? { reopened_from: prevClosed.id } : {}),
        verdict: null,
        summary,
        real_path: null,
        evidence_refs: evidenceRefs,
        objective_revision: null,
        advice_sent: true,
        last_advised_at: null,
        last_advised_sig: null,
        last_advised_done_steps: [],
        last_advised_status: null,
        last_advised_msg_seq: 0,
        created_at: nowIso,
        updated_at: nowIso,
      });
    }
  }

  return {
    openConcerns: [...directionByTask.values(), ...generalById.values()],
    autoResolved,
    closedGeneral,
  };
}
