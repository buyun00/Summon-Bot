import { esc, icon } from './dom.js';
import { ui } from './state.js';
import { findPromptAnswer } from './timeline.js';

function renderAnsweredPrompt(message, prompt, kind, descHtml, answered) {
  if (answered.closed) {
    return `<div class="prompt-card is-${esc(kind)} is-answered is-closed" data-prompt-msg="${esc(message.id)}">
        <div class="prompt-card-head"><span class="prompt-kind-badge is-closed">已翻篇</span><span class="prompt-closed-reason">${esc(answered.reason || '已随对话推进')}</span></div>
      </div>`;
  }
  if (answered.skipped) {
    return `<div class="prompt-card is-${esc(kind)} is-answered is-skipped" data-prompt-msg="${esc(message.id)}">
        <div class="prompt-card-head"><span class="prompt-kind-badge is-skipped">${kind === 'secret' ? '已取消' : '已跳过'}</span>${prompt.title ? `<strong class="prompt-title">${esc(prompt.title)}</strong>` : ''}</div>
        ${descHtml}
        <div class="prompt-answer-row"><span class="prompt-answer-q">${kind === 'secret' ? '已取消本次隐私输入' : '已跳过本次选择，由 Bot 自行处理'}</span></div>
      </div>`;
  }
  const doneLabel = kind === 'secret' ? '已提交' : kind === 'permission' ? '已确认权限' : kind === 'confirm' ? '已确认' : '已提交选择';
  const rows = answered.answers.map(ans => {
    if (ans.redacted) {
      return `<div class="prompt-answer-row"><span class="prompt-answer-q">${esc(ans.label || ans.question_id)}</span><span class="prompt-answer-redacted">••••••</span></div>`;
    }
    const parts = [...(ans.selected_labels || [])];
    if (ans.custom_text) parts.push(ans.custom_text);
    return `<div class="prompt-answer-row"><span class="prompt-answer-q">${esc(ans.label || ans.question_id)}</span><span class="prompt-answer-v">${esc(parts.join(' · ') || '—')}</span></div>`;
  }).join('');
  return `<div class="prompt-card is-${esc(kind)} is-answered" data-prompt-msg="${esc(message.id)}">
      <div class="prompt-card-head"><span class="prompt-kind-badge is-done">${icon('check', 13)} ${esc(doneLabel)}</span>${prompt.title ? `<strong class="prompt-title">${esc(prompt.title)}</strong>` : ''}</div>
      ${descHtml}
      <div class="prompt-answer-list">${rows}</div>
    </div>`;
}

function renderPromptQuestion(q, qIndex, { message, prompt, draft, instantSingle, targetRoomAttr, busy }) {
  const qDraft = draft[q.id] || { selected: [], custom: '' };
  const modeTag = q.mode === 'multi' ? '多选' : q.mode === 'text' ? '填写' : '单选';
  const optionsHtml = q.mode !== 'text' ? `<div class="prompt-options">${(q.options || []).map(opt => {
    const selected = qDraft.selected.includes(opt.id);
    const toneClass = opt.tone === 'primary' ? 'tone-primary' : opt.tone === 'danger' ? 'tone-danger' : '';
    const optElId = `prompt-opt-${message.id}-${q.id}-${opt.id}`;
    return `<button type="button" id="${esc(optElId)}" class="prompt-option ${selected ? 'selected' : ''} ${toneClass}"
        data-action="prompt-toggle" data-msg-id="${esc(message.id)}" data-qid="${esc(q.id)}" data-opt-id="${esc(opt.id)}" data-mode="${esc(q.mode)}"${instantSingle ? ' data-instant="1"' : ''}${targetRoomAttr}
        aria-pressed="${selected}" ${!ui.protocolReady || busy ? 'disabled' : ''}>
        <span class="prompt-option-indicator ${q.mode === 'multi' ? 'is-checkbox' : 'is-radio'}" aria-hidden="true">${selected ? icon('check', 12) : ''}</span>
        <span class="prompt-option-copy">
          <span class="prompt-option-label">${esc(opt.label)}${busy && selected && instantSingle ? '<em class="prompt-rec-badge">提交中…</em>' : opt.recommended ? '<em class="prompt-rec-badge">推荐</em>' : ''}</span>
          ${opt.description ? `<small class="prompt-option-desc">${esc(opt.description)}</small>` : ''}
        </span>
      </button>`;
  }).join('')}</div>` : '';
  const inputId = `prompt-input-${message.id}-${q.id}`;
  const placeholder = q.custom_placeholder || (q.mode === 'text' ? '请输入回答，按 Enter 提交…' : q.mode === 'multi' ? '补充说明或自填其他选项（选填，Enter 提交）' : '或自定义填写其他想法（Enter 提交）…');
  const customHtml = (q.mode === 'text' || q.allow_custom)
    ? `<div class="prompt-custom-wrap"><input type="text" id="${esc(inputId)}" class="prompt-custom-input"
          data-msg-id="${esc(message.id)}" data-qid="${esc(q.id)}" data-mode="${esc(q.mode)}"${targetRoomAttr}
          value="${esc(qDraft.custom || '')}" placeholder="${esc(placeholder)}" ${busy ? 'disabled' : ''}></div>`
    : '';
  const allSelected = q.mode === 'multi' && (q.options || []).length > 0 && (q.options || []).every(opt => qDraft.selected.includes(opt.id));
  const selectAllBtn = q.mode === 'multi' && (q.options || []).length > 1
    ? `<button type="button" class="text-button" style="font-size:12px;padding:0 4px" data-action="prompt-select-all" data-msg-id="${esc(message.id)}" data-qid="${esc(q.id)}"${targetRoomAttr} ${busy ? 'disabled' : ''}>${allSelected ? '取消全选' : '全选'}</button>`
    : '';
  return `<div class="prompt-question" data-qid="${esc(q.id)}">
      <div class="prompt-question-head">
        <span class="prompt-question-label">${prompt.questions.length > 1 ? `${qIndex + 1}. ` : ''}${esc(q.label)}</span>
        <span class="prompt-question-meta">${selectAllBtn}${esc(modeTag)}${q.required === false ? ' · 选填' : ''}</span>
      </div>
      ${optionsHtml}${customHtml}
    </div>`;
}

export function renderMessagePrompt(message, timeline, { targetRoomId = null, ctx = null } = {}) {
  const prompt = message?.prompt;
  if (!prompt?.questions?.length) return '';
  const kind = prompt.kind || 'question';
  const kindLabel = kind === 'secret' ? '隐私输入' : kind === 'permission' ? '权限确认' : kind === 'confirm' ? '操作确认' : '待你选择';
  const descHtml = prompt.description ? `<p class="prompt-description">${esc(prompt.description)}</p>` : '';
  const targetRoomAttr = targetRoomId ? ` data-target-room="${esc(targetRoomId)}"` : '';
  const answered = findPromptAnswer(message, timeline, ctx);
  if (answered) return renderAnsweredPrompt(message, prompt, kind, descHtml, answered);
  const busy = ui.promptSubmitting.has(message.id);
  if (kind === 'secret') {
    const openLabel = prompt.submit_label || (prompt.secret_target?.kind === 'hub_login' ? '登录' : '填写');
    return `<div class="prompt-card is-secret" data-prompt-msg="${esc(message.id)}"${targetRoomAttr}>
      <div class="prompt-card-head">
        <span class="prompt-kind-badge">${icon('shield', 13)} 隐私输入</span>
        ${prompt.title ? `<strong class="prompt-title">${esc(prompt.title)}</strong>` : ''}
      </div>
      ${descHtml}
      <div class="prompt-card-foot">
        <button type="button" class="secondary-button prompt-skip-btn" data-action="prompt-skip" data-msg-id="${esc(message.id)}"${targetRoomAttr} ${!ui.protocolReady || busy ? 'disabled' : ''}>取消</button>
        <button type="button" class="primary-button prompt-submit-btn prompt-secret-open-btn" data-action="prompt-secret-open" data-msg-id="${esc(message.id)}"${targetRoomAttr} ${!ui.protocolReady || busy ? 'disabled' : ''}>${busy ? '提交中…' : esc(openLabel)}</button>
      </div>
    </div>`;
  }
  const draft = ui.promptDrafts.get(message.id) || {};
  const ready = isPromptReady(prompt, draft);
  const instantSingle = isInstantSingleChoicePrompt(prompt);
  const instantCustom = instantSingle && Boolean(prompt.questions[0].allow_custom);
  const hasInstantCustomText = instantCustom && Boolean((draft[prompt.questions[0].id]?.custom || '').trim());
  const submitLabel = prompt.submit_label || (kind === 'permission' ? '确认授权' : kind === 'confirm' ? '确认' : '提交选择');
  const form = { message, prompt, draft, instantSingle, targetRoomAttr, busy };
  const questionsHtml = prompt.questions.map((q, index) => renderPromptQuestion(q, index, form)).join('');
  const submitBtnHtml = !instantSingle
    ? `<button type="button" class="primary-button prompt-submit-btn" data-action="prompt-submit" data-msg-id="${esc(message.id)}"${targetRoomAttr} ${!ui.protocolReady || busy || !ready ? 'disabled' : ''}>${busy ? '提交中…' : esc(submitLabel)}</button>`
    : instantCustom
      ? `<button type="button" class="primary-button prompt-submit-btn" data-action="prompt-submit" data-msg-id="${esc(message.id)}"${targetRoomAttr} ${hasInstantCustomText ? '' : 'hidden'} ${!ui.protocolReady || busy || !hasInstantCustomText ? 'disabled' : ''}>${busy ? '提交中…' : esc(submitLabel)}</button>`
      : '';
  return `<div class="prompt-card is-${esc(kind)}" data-prompt-msg="${esc(message.id)}"${targetRoomAttr}>
    <div class="prompt-card-head"><span class="prompt-kind-badge">${esc(kindLabel)}</span>${prompt.title ? `<strong class="prompt-title">${esc(prompt.title)}</strong>` : ''}</div>
    ${descHtml}
    <div class="prompt-questions">${questionsHtml}</div>
    <div class="prompt-card-foot">
      ${!instantSingle || instantCustom ? '<span class="prompt-enter-hint">Enter 提交</span>' : ''}
      <button type="button" class="secondary-button prompt-skip-btn" data-action="prompt-skip" data-msg-id="${esc(message.id)}"${targetRoomAttr} ${!ui.protocolReady || busy ? 'disabled' : ''}>跳过</button>
      ${submitBtnHtml}
    </div>
  </div>`;
}

export function isPromptReady(prompt, draft) {
  if (!prompt?.questions?.length) return false;
  return prompt.questions.every(q => {
    if (q.required === false) return true;
    const item = draft?.[q.id];
    const hasSelected = Array.isArray(item?.selected) && item.selected.length > 0;
    const hasCustom = typeof item?.custom === 'string' && item.custom.trim().length > 0;
    return q.mode === 'text' ? hasCustom : (hasSelected || hasCustom);
  });
}

export function isInstantSingleChoicePrompt(prompt) {
  return Boolean(
    prompt &&
    (prompt.kind || 'question') !== 'secret' &&
    prompt.questions?.length === 1 &&
    prompt.questions[0].mode === 'single' &&
    (prompt.questions[0].options?.length || 0) > 0
  );
}
