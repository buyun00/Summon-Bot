import { replaceExactOnce } from './transform.mjs';

// Visual warning banner & placeholder for unrestorable hubCrossReply in app/composer.js.
export function warnDraft(code, label) {
  let out = code;
  out = replaceExactOnce(
    out,
    label,
    'composer-cross-room-quote-broken-state',
    [
      '  if (isSummonHubRoom(room) && ui.hubCrossReply) {',
      '    const cr = ui.hubCrossReply;',
      '    inlineQuoteItems.push(`<div class="composer-inline-quote is-reply is-cross-room">',
      '      <div class="composer-quote-body">',
      '        <span class="task-anchor-badge">回原群</span>',
      '        <span class="composer-quote-author">${esc(cr.roomName)} · ${esc(cr.senderName)}：</span>',
      '        <span class="composer-quote-text">${esc(cr.preview)}</span>',
      '      </div>',
      '      <button type="button" class="icon-button composer-quote-close" data-action="cancel-hub-cross-reply" aria-label="取消回复原群">${icon(\'close\', 14)}</button>',
      '    </div>`);',
      '  }',
    ].join('\n'),
    [
      '  if (isSummonHubRoom(room) && ui.hubCrossReply) {',
      '    const cr = ui.hubCrossReply;',
      '    const targetRoom = cr.roomId ? [...(state.rooms || []), ...(state.shelvedRooms || [])].find(r => r.id === cr.roomId && !r.archived_at) : null;',
      '    const broken = Boolean(cr.invalid || !cr.roomId || ((ui.stateSnapshot || ui.protocolReady) && (!targetRoom || isSummonHubRoom(targetRoom))));',
      '    inlineQuoteItems.push(`<div class="composer-inline-quote is-reply is-cross-room${broken ? " is-broken" : ""}"${broken ? \' role="alert"\' : ""}>',
      '      <div class="composer-quote-body">',
      '        <span class="task-anchor-badge">${broken ? "目标失效" : "回原群"}</span>',
      '        <span class="composer-quote-author">${esc(cr.roomName || "原群")}${!broken && cr.senderName ? " · " + esc(cr.senderName) : ""}：</span>',
      '        <span class="composer-quote-text">${esc(broken ? (cr.error || "原跨群回复目标无法恢复（原群不存在或已归档），已保留草稿并阻止误发，点右侧 × 解除") : cr.preview)}</span>',
      '      </div>',
      '      <button type="button" class="icon-button composer-quote-close" data-action="cancel-hub-cross-reply" aria-label="取消回复原群">${icon(\'close\', 14)}</button>',
      '    </div>`);',
      '  }',
    ].join('\n'),
  );
  out = replaceExactOnce(
    out,
    label,
    'composer-cross-room-placeholder',
    [
      '  const canvasDesign = ui.canvasDesignModeByRoom?.[composerKey(room.id)] || null;',
      '  const canvasPrefill = ui.canvasPrefillByRoom?.[composerKey(room.id)] || null;',
      '  const composerPlaceholder = canvasDesign',
      "    ? `说说想怎么调整画布 ${canvasDesign.file || 'index.html'} 的布局、数据或交互…`",
      '    : canvasPrefill',
      "      ? `编辑后定向发送给 ${canvasPrefill.targetName || '负责伙伴'}…`",
      '      : isSummonHubRoom(room) && ui.hubCrossReply',
      '        ? `直接回复到「${ui.hubCrossReply.roomName}」…`',
    ].join('\n'),
    [
      '  const canvasDesign = ui.canvasDesignModeByRoom?.[composerKey(room.id)] || null;',
      '  const canvasPrefill = ui.canvasPrefillByRoom?.[composerKey(room.id)] || null;',
      '  const composerPlaceholder = canvasDesign',
      "    ? `说说想怎么调整画布 ${canvasDesign.file || 'index.html'} 的布局、数据或交互…`",
      '    : canvasPrefill',
      "      ? `编辑后定向发送给 ${canvasPrefill.targetName || '负责伙伴'}…`",
      '      : isSummonHubRoom(room) && ui.hubCrossReply',
      '        ? (ui.hubCrossReply.invalid || ((ui.stateSnapshot || ui.protocolReady) && ![...(state.rooms || []), ...(state.shelvedRooms || [])].some(r => r.id === ui.hubCrossReply.roomId && !r.archived_at))',
      '            ? "跨群回复目标已失效，草稿已保留（点上方 × 解除锁定）"',
      '            : `直接回复到「${ui.hubCrossReply.roomName}」…`)',
    ].join('\n'),
  );
  return out;
}

const guardCrossReplySubmitAndPinNodeLite = [
  '  const room = roomById(form.dataset.roomId);',
  '  if (room && isSummonHubRoom(room) && ui.hubCrossReply && isBrokenCrossReply(ui.hubCrossReply)) {',
  '    throw new Error(ui.hubCrossReply.error || `无法恢复原群「${ui.hubCrossReply.roomName || "未知群聊"}」回复目标，已保留草稿并阻止误发；请点取消跨群回复后再处理。`);',
  '  }',
  '  if (!room || sendBusy(room.id)) return;',
  '  const pinnedNodeId = activeNodeId();',
  "  const editor = $('#message-input', form);",
  '  const { text, mentionIds } = readComposerEditor(editor);',
  '  const attachments = attachmentDrafts(room.id), references = ui.draftReferences[composerKey(room.id, pinnedNodeId)] || [];',
  '  if (!text.trim() && !attachments.length && !references.length) return;',
  '  reportComposingSignal(room.id, false);',
  '  closeComposerMentionPopover();',
  '  if (isSummonHubRoom(room) && ui.hubCrossReply) {',
  '    const target = ui.hubCrossReply;',
  '    if (isBrokenCrossReply(target)) {',
  '      throw new Error(target.error || "跨群回复目标已失效，已保留草稿并阻止误发。");',
  '    }',
  '    const crossPayload = crossRoomReplyPayload(target, text, references, attachments);',
  '    const sendKey = composerKey(room.id, pinnedNodeId);',
  '    ui.sendingRooms.add(sendKey);',
  '    render();',
  '    try {',
  "      await api(roomPath(target.roomId) + '/messages', 'POST', crossPayload, { nodeId: pinnedNodeId });",
  '      for (const item of attachments) if (item.preview) URL.revokeObjectURL(item.preview);',
  "      ui.drafts[sendKey] = ''; ui.draftTargets[sendKey] = []; ui.draftAttachments[sendKey] = []; ui.draftReferences[sendKey] = [];",
  '      delete ui.hubCrossReplies[sendKey];',
].join('\n');

// Block accidental mis-send when hubCrossReply target cannot be restored & pin nodeId in app/send-message.js.
export function guardSend(code, label) {
  let out = code;
  out = replaceExactOnce(
    out,
    label,
    'import-activeNodeId-and-isBrokenCrossReply',
    [
      'import {',
      '  DRAFT_ROOM_ID, attachmentDrafts, composerKey, eggBotMember, isSummonHubRoom, messageRef,',
      '  newClientId, roomById, roomPath, sendBusy, state, ui,',
      "} from './state.js';",
    ].join('\n'),
    [
      'import {',
      '  DRAFT_ROOM_ID, activeNodeId, attachmentDrafts, composerKey, eggBotMember, isBrokenCrossReply,',
      '  isSummonHubRoom, messageRef, newClientId, roomById, roomPath, sendBusy, state, ui,',
      "} from './state.js';",
    ].join('\n'),
  );
  out = replaceExactOnce(
    out,
    label,
    'guard-cross-reply-submit-and-pin-node',
    [
      '  const room = roomById(form.dataset.roomId);',
      '  if (!room || sendBusy(room.id)) return;',
      "  const editor = $('#message-input', form);",
      '  const { text, mentionIds } = readComposerEditor(editor);',
      '  const attachments = attachmentDrafts(room.id), references = ui.draftReferences[composerKey(room.id)] || [];',
      '  if (!text.trim() && !attachments.length && !references.length) return;',
      '  reportComposingSignal(room.id, false);',
      '  closeComposerMentionPopover();',
      '  if (isSummonHubRoom(room) && ui.hubCrossReply) {',
      '    const target = ui.hubCrossReply;',
      '    const crossPayload = crossRoomReplyPayload(target, text, references, attachments);',
      '    const sendKey = composerKey(room.id);',
      '    ui.sendingRooms.add(sendKey);',
      '    render();',
      '    try {',
      "      await api(roomPath(target.roomId) + '/messages', 'POST', crossPayload);",
      '      for (const item of attachments) if (item.preview) URL.revokeObjectURL(item.preview);',
      "      ui.drafts[sendKey] = ''; ui.draftTargets[sendKey] = []; ui.draftAttachments[sendKey] = []; ui.draftReferences[sendKey] = [];",
      '      ui.hubCrossReply = null;',
    ].join('\n'),
    guardCrossReplySubmitAndPinNodeLite,
  );
  return out;
}
