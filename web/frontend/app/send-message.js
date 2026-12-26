import { api, render, scheduleRefresh, toast } from './commands.js';
import { closeComposerMentionPopover, selectedMentions } from './composer.js';
import { $ } from './dom.js';
import { buildHubIdeaVirtual } from './hub-feed.js';
import { extractMentionsFromText, readComposerEditor } from './input-size.js';
import { submitDraftGroupMessage } from './navigation.js';
import { queueLocalMessage, sendLocalMessage } from './outbox.js';
import { reportComposingSignal, scheduleIdleGapPresence } from './presence.js';
import { clearRoomPendingPromptOptimistic, scheduleHubItemExit } from './prompts.js';
import { resolveCanvasDesignLeadId, restoreCanvasDesignDraft, restoreCanvasPrefillDraft } from './room-canvas/sandbox-host.js';
import {
  DRAFT_ROOM_ID, attachmentDrafts, composerKey, eggBotMember, isSummonHubRoom, messageRef,
  newClientId, roomById, roomPath, sendBusy, state, ui,
} from './state.js';

function crossRoomReplyPayload(target, text, references, attachments) {
  const targetRoom = roomById(target.roomId);
  const targetMembers = targetRoom?.members || [];
  const mentions = target.senderId && target.senderId !== 'user' && target.senderId !== 'system' && targetMembers.includes(target.senderId)
    ? [target.senderId]
    : [];
  return {
    text,
    mentions,
    references,
    attachments: attachments.map(item => ({ kind: 'file', id: item.attachment.id })),
    ...(target.messageId ? { reply_to: messageRef(target.messageId) } : {}),
    ...(target.taskId ? { task_id: target.taskId } : {}),
    clientId: newClientId(),
  };
}

function dismissSubmittedIdea(tweakingIdea) {
  ui.draftIdeaTweak = null;
  state.openIdeas = (state.openIdeas || []).filter(item => item.id !== tweakingIdea.id);
  if (state.fieldSummary) state.fieldSummary.open_ideas = state.openIdeas.length;
  scheduleHubItemExit(`idea:${tweakingIdea.id}`, {
    kind: 'idea',
    item: buildHubIdeaVirtual(tweakingIdea),
    statusText: '已交由 Summon 微调',
    tone: 'ok',
    holdMs: 950,
  });
  void api(`/api/field/ideas/${encodeURIComponent(tweakingIdea.id)}/action`, 'POST', { action: 'dismiss', dispatch: false }).catch(() => {});
}

export async function submitRoomMessage(form) {
  if (form.dataset.roomId === DRAFT_ROOM_ID) {
    return submitDraftGroupMessage(form.elements.content.value);
  }
  const room = roomById(form.dataset.roomId);
  if (!room || sendBusy(room.id)) return;
  const editor = $('#message-input', form);
  const { text, mentionIds } = readComposerEditor(editor);
  const attachments = attachmentDrafts(room.id), references = ui.draftReferences[composerKey(room.id)] || [];
  if (!text.trim() && !attachments.length && !references.length) return;
  reportComposingSignal(room.id, false);
  closeComposerMentionPopover();
  if (isSummonHubRoom(room) && ui.hubCrossReply) {
    const target = ui.hubCrossReply;
    const crossPayload = crossRoomReplyPayload(target, text, references, attachments);
    const sendKey = composerKey(room.id);
    ui.sendingRooms.add(sendKey);
    render();
    try {
      await api(roomPath(target.roomId) + '/messages', 'POST', crossPayload);
      for (const item of attachments) if (item.preview) URL.revokeObjectURL(item.preview);
      ui.drafts[sendKey] = ''; ui.draftTargets[sendKey] = []; ui.draftAttachments[sendKey] = []; ui.draftReferences[sendKey] = [];
      ui.hubCrossReply = null;
      clearRoomPendingPromptOptimistic(target.roomId, target.messageId, target.taskId);
      if (target.hubKey && target.hubItem) {
        scheduleHubItemExit(target.hubKey, {
          kind: 'question',
          item: target.hubItem,
          statusText: `已回复至「${target.roomName}」`,
          tone: 'ok',
          holdMs: 1200,
        });
      } else {
        toast(`已回复至「${target.roomName}」`);
      }
      scheduleRefresh(180);
    } finally {
      ui.sendingRooms.delete(sendKey);
      render();
    }
    return;
  }
  const sendKey = composerKey(room.id);
  const canvasDesign = ui.canvasDesignModeByRoom?.[sendKey] || null;
  const canvasPrefill = !canvasDesign ? (ui.canvasPrefillByRoom?.[sendKey] || null) : null;
  const tweakingIdea = isSummonHubRoom(room) ? ui.draftIdeaTweak : null;
  let finalText = text;
  let mentions = extractMentionsFromText(room, text, [...mentionIds, ...selectedMentions(room)]);
  let directed = false;
  let compact = false;
  let isCanvasDesign = false;
  let isIsolatedCanvasMode = false;
  if (canvasDesign) {
    const leadId = (canvasDesign.leadId && (room.members || []).includes(canvasDesign.leadId))
      ? canvasDesign.leadId
      : resolveCanvasDesignLeadId(room);
    if (!leadId) {
      toast('当前群未找到 Summon 群主，已取消发送以避免误广播', true);
      return;
    }
    mentions = [leadId];
    const targetFile = canvasDesign.file || 'index.html';
    finalText = `[调整本群画布 canvas/${targetFile}] ${text.trim()}`;
    directed = true;
    compact = true;
    isCanvasDesign = true;
    isIsolatedCanvasMode = true;
  } else if (canvasPrefill) {
    const targetId = canvasPrefill.targetBotId;
    if (!targetId || !(room.members || []).includes(targetId)) {
      toast('原定向目标已不在当前群聊中，已取消发送', true);
      return;
    }
    mentions = [targetId];
    directed = canvasPrefill.directed !== false;
    compact = Boolean(canvasPrefill.compact);
    isIsolatedCanvasMode = true;
  } else if (tweakingIdea) {
    const eggId = tweakingIdea.source_bot_id || eggBotMember()?.id || null;
    if (eggId && (room.members || []).includes(eggId) && !mentions.includes(eggId)) {
      mentions = [...mentions, eggId];
    }
    const cleanBody = text.trim();
    const prefix = `关于建议「${tweakingIdea.title || '协作建议'}」`;
    finalText = cleanBody ? `${prefix}：${cleanBody}` : prefix;
  }
  const payload = {
    text: finalText,
    mentions,
    references,
    attachments: attachments.map(item => ({ kind: 'file', id: item.attachment.id })),
    ...(directed ? { directed: true } : {}),
    ...(compact ? { compact: true } : {}),
    ...(isCanvasDesign ? { canvas_design: true } : {}),
    ...(!isIsolatedCanvasMode && ui.draftReplies[sendKey] ? { reply_to: messageRef(ui.draftReplies[sendKey].id) } : {}),
    ...(!isIsolatedCanvasMode && ui.draftTaskByRoom[sendKey]?.id ? { task_id: ui.draftTaskByRoom[sendKey].id } : {}),
  };
  const entry = queueLocalMessage(room.id, payload, attachments);
  for (const item of attachments) if (item.preview) URL.revokeObjectURL(item.preview);
  if (isCanvasDesign) {
    restoreCanvasDesignDraft(room.id);
  } else if (canvasPrefill) {
    restoreCanvasPrefillDraft(room.id);
  } else {
    ui.drafts[composerKey(room.id)] = ''; ui.draftTargets[composerKey(room.id)] = []; ui.draftAttachments[composerKey(room.id)] = []; ui.draftReferences[composerKey(room.id)] = [];
    delete ui.draftReplies[composerKey(room.id)];
    delete ui.draftTaskByRoom[composerKey(room.id)];
  }
  if (tweakingIdea) {
    dismissSubmittedIdea(tweakingIdea);
  }
  await sendLocalMessage(entry,true);
  scheduleIdleGapPresence(room.id);
}
