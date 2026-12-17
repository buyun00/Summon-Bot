import { addDraftReference } from './attachments.js';
import { readList } from './client.js';
import { act, api, openModal, render } from './commands.js';
import { $, esc, statusPill } from './dom.js';
import { nameOf } from './identity.js';
import { renderReference } from './message-parts.js';
import { field, selectField } from './modals.js';
import { navigate, selectRoom } from './navigation.js';
import { attachmentDrafts, composerKey, newClientId, refType, roomById, roomPath, state, ui, workspaceById } from './state.js';

export async function addReference() {
  const room = roomById(ui.roomId);
  if (!room) return;
  const [items, workspaces] = await Promise.all([
    readList('/api/files?room=' + encodeURIComponent(room.id)).catch(() => []),
    state.workspaces?.length ? Promise.resolve(state.workspaces) : readList('/api/workspaces').catch(() => []),
  ]);
  if (workspaces.length) state.workspaces = workspaces;
  if (ui.roomId !== room.id) return;
  const options = [{ value:'',label:'选择平台资料' }, ...items.map(item => ({ value:item.id, label:item.name || item.path }))];
  const wsOptions = [{ value:'', label:'选择授权工作区（活文件引用）' }];
  const seenWsIds = new Set();
  if (room.room_workspace?.id) {
    seenWsIds.add(room.room_workspace.id);
    wsOptions.push({ value: room.room_workspace.id, label: `[群默认工作区] ${room.room_workspace.name} (${room.room_workspace.path})` });
  }
  for (const att of (room.attached_workspaces || [])) {
    if (!att?.id || seenWsIds.has(att.id)) continue;
    seenWsIds.add(att.id);
    wsOptions.push({ value: att.id, label: `[附属工作区] ${att.name} (${att.path})` });
  }
  for (const ws of workspaces) {
    if (!ws?.id || seenWsIds.has(ws.id)) continue;
    seenWsIds.add(ws.id);
    wsOptions.push({ value: ws.id, label: `${ws.name} (${ws.path})` });
  }
  const defaultWs = room.room_workspace?.id || room.attached_workspaces?.[0]?.id || workspaces[0]?.id || '';
  openModal('添加资料或工作区文件引用','',
    selectField('平台资料','file',options,'') +
    field('或填写平台文件 ID','file_id','',{ placeholder:'可引用的平台文件 ID' }) +
    '<hr style="border:none;border-top:1px solid var(--line);margin:12px 0">' +
    selectField('工作区活文件 · 目录','workspace_id',wsOptions,defaultWs) +
    '<div class="ws-browser" data-ws-browser>' +
      '<div class="ws-browser-bar">' +
        '<span class="ws-browser-crumb" data-ws-crumb>目录：/</span>' +
        '<button type="button" class="secondary-button ws-browser-up" data-ws-up disabled>上级目录</button>' +
      '</div>' +
      '<div class="ws-browser-list" data-ws-list role="listbox" aria-label="工作区文件列表"><div class="ws-browser-empty">选择工作区后浏览文件</div></div>' +
    '</div>' +
    field('工作区相对路径','workspace_path','',{ placeholder:'例如 docs/readme.md 或 dist/output.html' }),
    data => {
      const wsId = data.get('workspace_id')?.trim();
      const wsPath = data.get('workspace_path')?.trim().replace(/\\/g, '/').replace(/^\/+/, '');
      if (wsId && wsPath) {
        addDraftReference(room.id, { kind: 'workspace_file', workspace_id: wsId, path: wsPath });
        return;
      }
      const id = data.get('file_id').trim() || data.get('file');
      if (id) addDraftReference(room.id,{ kind:'file',id });
      else throw new Error('请选择平台资料、填写文件 ID，或选择工作区与相对路径。');
    },'加入消息');

  setupWorkspaceBrowser(defaultWs);
}

function renderWorkspaceEntries(listEl, pathInput, loadedEntries, nextCursor) {
  if (!loadedEntries.length) {
    listEl.innerHTML = '<div class="ws-browser-empty">此目录暂无可读文件</div>';
    return;
  }
  const sorted = [...loadedEntries].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1));
  const itemsHtml = sorted.map(entry => {
    const isDir = entry.kind === 'directory';
    const selected = !isDir && pathInput.value.trim() === entry.path;
    return `<button type="button" class="ws-browser-item${selected ? ' selected' : ''}" role="option" aria-selected="${selected ? 'true' : 'false'}" data-ws-entry-kind="${isDir ? 'directory' : 'file'}" data-ws-entry-path="${esc(entry.path)}">${isDir ? '📁' : '📄'} <span>${esc(entry.name)}${isDir ? '/' : ''}</span></button>`;
  }).join('');
  const moreHtml = nextCursor
    ? '<button type="button" class="secondary-button ws-browser-more" data-ws-more>加载更多</button>'
    : '';
  listEl.innerHTML = itemsHtml + moreHtml;
}

function bindWorkspaceBrowser({ wsSelect, pathInput, listEl, upBtn, loadDir, directory, cursor }) {
  wsSelect?.addEventListener('change', () => {
    pathInput.value = '';
    void loadDir(wsSelect.value, '.');
  });
  upBtn?.addEventListener('click', () => {
    if (directory() === '.') return;
    const parts = directory().split('/').filter(Boolean);
    parts.pop();
    void loadDir(wsSelect.value, parts.length ? parts.join('/') : '.');
  });
  listEl?.addEventListener('click', event => {
    const moreBtn = event.target.closest('[data-ws-more]');
    if (moreBtn && cursor()) {
      void loadDir(wsSelect.value, directory(), cursor());
      return;
    }
    const btn = event.target.closest('[data-ws-entry-path]');
    if (!btn) return;
    const kind = btn.dataset.wsEntryKind;
    const entryPath = btn.dataset.wsEntryPath;
    if (kind === 'directory') {
      void loadDir(wsSelect.value, entryPath);
    } else {
      pathInput.value = entryPath;
      for (const el of listEl.querySelectorAll('.ws-browser-item')) {
        const isSelf = el === btn;
        el.classList.toggle('selected', isSelf);
        el.setAttribute('aria-selected', isSelf ? 'true' : 'false');
      }
    }
  });
}

function setupWorkspaceBrowser(defaultWs) {
  const form = $('#modal-form');
  if (!form) return;
  const wsSelect = form.elements.workspace_id;
  const pathInput = form.elements.workspace_path;
  const crumbEl = $('[data-ws-crumb]', form);
  const upBtn = $('[data-ws-up]', form);
  const listEl = $('[data-ws-list]', form);
  let currentDir = '.';
  let browseSeq = 0;
  let loadedEntries = [];
  let nextCursor = null;

  async function loadDir(wsId, dir = '.', cursor = null) {
    const seq = ++browseSeq;
    const append = Boolean(cursor);
    if (!append) {
      currentDir = dir || '.';
      loadedEntries = [];
      nextCursor = null;
    }
    if (!wsId) {
      crumbEl.textContent = '目录：/';
      upBtn.disabled = true;
      listEl.innerHTML = '<div class="ws-browser-empty">选择工作区后浏览文件</div>';
      return;
    }
    crumbEl.textContent = currentDir === '.' ? '目录：/' : `目录：/${currentDir}`;
    upBtn.disabled = currentDir === '.';
    if (!append) {
      listEl.innerHTML = '<div class="ws-browser-empty">加载中…</div>';
    } else {
      const moreBtn = $('[data-ws-more]', listEl);
      if (moreBtn) { moreBtn.disabled = true; moreBtn.textContent = '加载中…'; }
    }
    try {
      const query = '?directory=' + encodeURIComponent(currentDir) + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      const res = await api('/api/workspaces/' + encodeURIComponent(wsId) + query);
      if (seq !== browseSeq || !form.isConnected) return;
      const incoming = Array.isArray(res?.items) ? res.items : [];
      const seen = new Set(loadedEntries.map(item => item.path));
      for (const item of incoming) {
        if (!seen.has(item.path)) {
          seen.add(item.path);
          loadedEntries.push(item);
        }
      }
      nextCursor = res?.next_cursor && res.next_cursor !== cursor ? res.next_cursor : null;
      renderWorkspaceEntries(listEl, pathInput, loadedEntries, nextCursor);
    } catch (error) {
      if (seq !== browseSeq || !form.isConnected) return;
      if (append) renderWorkspaceEntries(listEl, pathInput, loadedEntries, nextCursor);
      else listEl.innerHTML = `<div class="ws-browser-empty">${esc(error.message || '无法读取工作区目录')}</div>`;
    }
  }

  bindWorkspaceBrowser({ wsSelect, pathInput, listEl, upBtn, loadDir, directory: () => currentDir, cursor: () => nextCursor });
  if (defaultWs) void loadDir(defaultWs, '.');
}

function showCallDetails(value) {
  const status = typeof value.result?.status === 'string' ? value.result.status : (value.status || 'unknown');
  const httpStatus = typeof value.result?.status === 'number' ? value.result.status : null;
  const exitCode = Number.isInteger(value.result?.exit_code) ? value.result.exit_code
    : (Number.isInteger(value.result?.native?.exit_code) ? value.result.native.exit_code
      : (Number.isInteger(value.result?.output?.exit_code) ? value.result.output.exit_code : null));
  const errText = value.result?.error || value.result?.output?.error || '';
  const errCode = value.result?.code || value.result?.output?.code || '';
  const outText = typeof value.result?.output === 'string'
    ? value.result.output
    : (value.result?.output?.text || value.result?.output?.message || '');
  const summaryRows = [
    `<dt>工具</dt><dd>${esc(value.tool || '—')}</dd>`,
    `<dt>状态</dt><dd>${statusPill(status)}</dd>`,
    httpStatus !== null ? `<dt>HTTP 状态</dt><dd>${esc(String(httpStatus))}</dd>` : '',
    exitCode !== null ? `<dt>退出码</dt><dd>${esc(String(exitCode))}</dd>` : '',
    value.submitted_by?.id ? `<dt>发起者</dt><dd>${esc(nameOf(value.submitted_by.id))}</dd>` : '',
    value.target?.kind && value.target?.id ? `<dt>目标</dt><dd>${renderReference(value.target)}</dd>` : '',
    errText || errCode ? `<dt>错误信息</dt><dd class="execution-error">${esc([errCode, errText].filter(Boolean).join(' · '))}</dd>` : '',
    outText ? `<dt>结果摘要</dt><dd><pre class="execution-output">${esc(outText.slice(0, 2000))}</pre></dd>` : '',
  ].filter(Boolean).join('');
  return openModal('调用详情', value.tool || '', `<div class="execution-facts"><dl>${summaryRows}</dl></div><details style="margin-top:12px"><summary>查看原始数据</summary><pre class="execution-output">${esc(JSON.stringify(value, null, 2))}</pre></details>`);
}

export async function openReference(ref) {
  if (ref.kind === 'workspace_file') {
    const rawDownloadUrl = `/api/workspaces/${encodeURIComponent(ref.workspace_id)}/file?path=${encodeURIComponent(ref.path)}`;
    const downloadUrl = window.SummonHub?.apiPath?.(rawDownloadUrl) || rawDownloadUrl;
    const previewUrl = `${downloadUrl}&preview=1`;
    const ws = workspaceById(ref.workspace_id);
    const fileName = ref.path.split('/').pop() || ref.path;
    let contentLength = 0;
    try {
      const check = await fetch(downloadUrl, { method: 'HEAD' });
      if (!check.ok) {
        const msg = check.status === 404 ? '工作区文件已移动、重命名或被删除（404）。' : check.status === 403 ? '该工作区目录权限已撤销或无权读取（403）。' : `无法读取工作区文件（HTTP ${check.status}）。`;
        return openModal('工作区文件不可用', ws?.name || ref.workspace_id, `<p>${esc(msg)}</p><p><small>${esc(ref.path)}</small></p>`);
      }
      contentLength = Number(check.headers.get('content-length') || 0);
    } catch { /* fall through to modal with links */ }
    const ext = (fileName.match(/\.[^.]+$/)?.[0] || '').toLowerCase();
    const imageExts = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
    const textExts = new Set(['.txt', '.md', '.markdown', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.html', '.htm', '.xml', '.yml', '.yaml', '.csv', '.py', '.sh', '.ps1', '.swift', '.kt', '.java', '.go', '.rs', '.c', '.h', '.cpp', '.sql', '.log', '.toml', '.ini', '.env']);
    let previewHtml = '';
    if (imageExts.has(ext)) {
      previewHtml = `<div class="ws-preview-box"><img class="ws-preview-image" src="${esc(previewUrl)}" alt="${esc(fileName)}"></div>`;
    } else if (textExts.has(ext) && contentLength <= 131072) {
      try {
        const res = await fetch(previewUrl);
        if (res.ok) previewHtml = `<pre class="execution-output ws-preview-text">${esc(await res.text())}</pre>`;
      } catch {}
    }
    return openModal('工作区活文件', ws?.name || ref.workspace_id,
      `<p><strong>${esc(fileName)}</strong></p><p><small>${esc(ref.path)}</small></p>` +
      previewHtml +
      `<div style="display:flex;gap:10px;margin-top:14px">
         <a class="primary-button" href="${esc(previewUrl)}" target="_blank" rel="noopener noreferrer">新标签页预览</a>
         <a class="secondary-button" href="${esc(downloadUrl)}" download="${esc(fileName)}">流式下载</a>
       </div>`);
  }
  if (ref.kind === 'file') {
    await navigate('overview');
    globalThis.SummonCanvasOverview?.focusFile(ref.id);
    return;
  }
  if (ref.kind === 'session' || ref.kind === 'conversation') {
    await navigate('overview');
    globalThis.SummonCanvasOverview?.focusExecution(ref);
    return;
  }
  if (ref.kind === 'bot') return act('open-bot-details',{ dataset:{ id:ref.id } });
  if (ref.kind === 'room') return selectRoom(ref.id);
  if (ref.kind === 'event') {
    const anchor = $('.messages [data-message-id="' + CSS.escape(ref.id) + '"]');
    if (anchor) {
      anchor.scrollIntoView({ block:'center' });
      $('.message-bubble',anchor)?.focus({ preventScroll:true });
      return;
    }
  }
  let value;
  if (ref.kind === 'event') value = await api('/api/events/' + encodeURIComponent(ref.id));
  else if (ref.kind === 'call') {
    value = await api('/api/calls/' + encodeURIComponent(ref.id));
    return showCallDetails(value);
  }
  else value = (await api('/api/platform/read','POST',{ arguments:{ ref } })).result;
  openModal(refType[ref.kind] || '引用','',`<pre class="execution-output">${esc(value.content ?? JSON.stringify(value,null,2))}</pre>`);
}

export function configurePin(ref, remove) {
  const room = roomById(ui.roomId);
  return api(roomPath(room.id),'PATCH',{ revision:room.revision, [remove ? 'pin_remove' : 'pin_add']:[ref] });
}

export function restoreMessageDraft(entry) {
  if (entry?.status !== 'rejected') return;
  const { roomId,clientId,payload,message } = entry;
  if (ui.drafts[composerKey(roomId)] || attachmentDrafts(roomId).length || ui.draftReferences[composerKey(roomId)]?.length
    || ui.draftTargets[composerKey(roomId)]?.length || ui.draftReplies[composerKey(roomId)])
    throw new Error('请先保存或清空输入框里的草稿，再恢复这条消息。');
  ui.drafts[composerKey(roomId)] = payload.text;
  ui.draftTargets[composerKey(roomId)] = payload.mentions || [];
  ui.draftReferences[composerKey(roomId)] = payload.references || [];
  ui.draftAttachments[composerKey(roomId)] = (message.attachments || []).map(attachment => ({
    key:newClientId(),status:'ready',name:attachment.name,size:attachment.size,attachment,
  }));
  if (payload.reply_to?.id) ui.draftReplies[composerKey(roomId)] = ui.messages.find(item => item.id === payload.reply_to.id) ??
    { id:payload.reply_to.id,roomId,content:'原消息' };
  delete ui.localMessages[composerKey(roomId)][clientId];
  render();
  $('#message-input')?.focus();
}
