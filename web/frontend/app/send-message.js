import { api, render, scheduleRefresh, toast } from './commands.js';
import { closeComposerMentionPopover, selectedMentions } from './composer.js';
import { $ } from './dom.js';
import { buildHubIdeaVirtual } from './hub-feed.js';
import { extractMentionsFromText, readComposerEditor } from './input-size.js';
import { submitDraftGroupMessage } from './navigation.js';
import { queueLocalMessage, sendLocalMessage } from './outbox.js';
import { reportComposingSignal, scheduleIdleGapPresence } from './presence.js';
import { clearRoomPendingPromptOptimistic, scheduleHubItemExit } from './prompts.js';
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
    statusText: '已交由 EggBot 微调',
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
  const tweakingIdea = isSummonHubRoom(room) ? ui.draftIdeaTweak : null;
  let finalText = text;
  let mentions = extractMentionsFromText(room, text, [...mentionIds, ...selectedMentions(room)]);
  if (tweakingIdea) {
    const eggId = tweakingIdea.source_bot_id || eggBotMember()?.id || null;
    if (eggId && (room.members || []).includes(eggId) && !mentions.includes(eggId)) {
      mentions = [...mentions, eggId];
    }
    const cleanBody = text.trim();
    const prefix = `关于建议「${tweakingIdea.title || '协作建议'}」`;
    finalText = cleanBody ? `${prefix}：${cleanBody}` : prefix;
  }
  const payload = { text: finalText, mentions, references, attachments:attachments.map(item => ({ kind:'file',id:item.attachment.id })),
    ...(ui.draftReplies[composerKey(room.id)] ? { reply_to:messageRef(ui.draftReplies[composerKey(room.id)].id) } : {}),
    ...(ui.draftTaskByRoom[composerKey(room.id)]?.id ? { task_id:ui.draftTaskByRoom[composerKey(room.id)].id } : {}) };
  const entry = queueLocalMessage(room.id,payload,attachments);
  for (const item of attachments) if (item.preview) URL.revokeObjectURL(item.preview);
  ui.drafts[composerKey(room.id)] = ''; ui.draftTargets[composerKey(room.id)] = []; ui.draftAttachments[composerKey(room.id)] = []; ui.draftReferences[composerKey(room.id)] = [];
  delete ui.draftReplies[composerKey(room.id)];
  delete ui.draftTaskByRoom[composerKey(room.id)];
  if (tweakingIdea) {
    dismissSubmittedIdea(tweakingIdea);
  }
  await sendLocalMessage(entry,true);
  scheduleIdleGapPresence(room.id);
}
