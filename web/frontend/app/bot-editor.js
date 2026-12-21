import { api, loadCurrent, openModal, render, toast } from './commands.js';
import { $, $$, esc, icon } from './dom.js';
import { closeModal, field, selectField } from './modals.js';
import { activeNodeId, botById, filePath, refKey, roomRef, state, ui } from './state.js';

export function archiveBotConfirm(bot) {
  if (!bot) return;
  openModal('归档 Bot', bot.name, '<p>归档后将自动移出所有群聊、打断其非共享在途执行，并从常用列表中隐藏。历史消息与私有文件仍对你只读保留，可随时恢复。</p>', async () => {
    await api('/api/bots/' + encodeURIComponent(bot.id) + '/archive', 'POST', { revision: bot.revision });
    if (ui.profileBotId === bot.id) ui.profileBotId = null;
  }, '确认归档');
}

export function deleteBotConfirm(bot) {
  if (!bot) return;
  openModal('彻底删除 Bot', bot.name, '<p>将永久删除该自定义 Bot 的配置与订阅，并清理其未完成任务。历史群消息仍保留发送者名称快照。</p>', async () => {
    await api('/api/bots/' + encodeURIComponent(bot.id), 'DELETE', { revision: bot.revision });
    if (ui.profileBotId === bot.id) ui.profileBotId = null;
  }, '彻底删除');
}

export function formatBotModelSummary(bot) {
  const m = bot?.model;
  const eff = bot?.effective_models;
  const modeText = !m ? '未绑定模型' : m.mode === 'follow_default' ? '跟随默认用途表' : m.mode === 'follow_connection' ? '固定连接 · 用途跟表' : '显式固定';
  if (!eff?.conversation) return modeText;
  const fmt = item => item ? `${item.id}${item.thinking_level ? ` (${item.thinking_level})` : ''}` : '—';
  return `${modeText} · ① ${fmt(eff.fast_read)} · ② ${fmt(eff.conversation)} · ③ ${fmt(eff.pi_session)}`;
}

function botEditorFields(bot, model, initialMode, settings) {
  const currentId = model?.connection_id || settings.activeId || settings.connections[0]?.id || '';
  const connOptions = settings.connections.map(item => ({ value:item.id, label:`${item.name || item.id}${item.active ? '（默认）' : ''}` }));
  if (currentId && !connOptions.some(item => item.value === currentId)) connOptions.push({ value:currentId, label:currentId + ' · 当前绑定' });
  const optionalConnOptions = [{ value:'', label:'沿用主连接' }, ...connOptions];
  const role = bot.role_id || '';
  const catalogRoles = (state.roles || []).map(item => ({ value: item.id, label: `${item.name} (${item.id})` }));
  const roles = [{ value:'', label:'未指定内置角色' }, ...(catalogRoles.length ? catalogRoles : [
    { value:'default', label:'默认成员 (default)' },
    { value:'group-lead', label:'主控（Summon） (group-lead)' },
  ])];
  if (role && !roles.some(item => item.value === role)) roles.push({ value:role, label:role });
  const modes = [
    { value:'follow_default', label:'跟随全局默认用途表（推荐）' },
    { value:'follow_connection', label:'固定连接，用途跟表' },
    { value:'custom', label:'显式固定 / 按用途覆盖' },
    { value:'none', label:'未绑定模型' },
  ];
  const fastOv = model?.purposes?.fast_read || {};
  const piOv = model?.purposes?.pi_session || {};
  const purposeOverridesHtml = `<details class="models-advanced" data-model-custom><summary>按用途单独覆盖（可选，如 ① 快读指定其他连接）</summary>
    <p class="form-help">① 快读（留空沿用主配置）</p>
    ${selectField('快读连接','fast_connection_id',optionalConnOptions,fastOv.connection_id || '')}
    ${field('快读模型','fast_model_id',fastOv.id || '',{ placeholder:'留空沿用连接/主模型' })}
    ${field('快读思考档','fast_thinking_level',fastOv.thinking_level ?? '',{ placeholder:'例如 off',list:'bot-all-thinking-levels' })}
    <p class="form-help">③ 独立 Pi（留空沿用主配置）</p>
    ${selectField('Pi 连接','pi_connection_id',optionalConnOptions,piOv.connection_id || '')}
    ${field('Pi 模型','pi_model_id',piOv.id || '',{ placeholder:'留空沿用连接/主模型' })}
    ${field('Pi 思考档','pi_thinking_level',piOv.thinking_level ?? '',{ placeholder:'例如 high / max',list:'bot-all-thinking-levels' })}
  </details>`;
  const html = field('名称','name',bot.name,{ required:true }) + field('行为指令','instructions',bot.instructions || '',{ type:'textarea',rows:5 }) +
    field('团队公开职责','public_duty',bot.public_duty || '') +
    selectField('内置职责','role_id',roles,role) +
    selectField('模型策略','model_mode',modes,initialMode) +
    `<p class="form-help" data-bot-model-effective>${esc(formatBotModelSummary(bot))}</p>` +
    `<div data-model-conn>${selectField('模型连接','connection_id',connOptions.length ? connOptions : [{ value:'',label:'暂无可用连接' }],currentId)}</div>` +
    `<div data-model-custom>${field('模型名称','model_id',model?.id || '',{ placeholder:'留空使用连接配置' })}${field('推理强度','thinking_level',model?.thinking_level || '',{ placeholder:'留空继承连接',list:'bot-thinking-levels' })}</div>` +
    purposeOverridesHtml +
    '<datalist id="bot-thinking-levels"></datalist><datalist id="bot-all-thinking-levels">' +
    ['off','minimal','low','medium','high','xhigh','max'].map(v => `<option value="${v}"></option>`).join('') +
    '</datalist>';
  return { html, role };
}

function purposeOverride(data, prefix) {
  const cid = data.get(prefix + '_connection_id').trim();
  const mid = data.get(prefix + '_model_id').trim();
  const tl = data.get(prefix + '_thinking_level').trim();
  if (!cid && !mid && !tl) return null;
  return { ...(cid ? { connection_id:cid } : {}), ...(mid ? { id:mid } : {}), ...(tl ? { thinking_level:tl } : {}) };
}

function botModelBinding(data) {
  const mode = data.get('model_mode');
  const connection_id = data.get('connection_id');
  const id = data.get('model_id').trim(), thinking_level = data.get('thinking_level').trim();
  let binding = null;
  if (mode === 'follow_default') binding = { mode:'follow_default' };
  else if (mode === 'follow_connection') {
    if (!connection_id) throw new Error('请选择一个模型连接');
    binding = { mode:'follow_connection', connection_id };
  } else if (mode === 'custom') {
    if (!connection_id) throw new Error('请选择一个模型连接');
    const purposes = {};
    const f = purposeOverride(data, 'fast'), p = purposeOverride(data, 'pi');
    if (f) purposes.fast_read = f;
    if (p) purposes.pi_session = p;
    binding = { mode:'custom', connection_id, ...(id ? { id } : {}), thinking_level:thinking_level || null,
      ...(Object.keys(purposes).length ? { purposes } : {}) };
  }
  return binding;
}

async function saveBotEdit(bot, path, role, data) {
  const binding = botModelBinding(data);
  const sameBinding = JSON.stringify(bot.model ?? null) === JSON.stringify(binding ?? null);
  await api(path, 'PATCH', {
    revision:bot.revision, name:data.get('name').trim(), instructions:data.get('instructions'), ...(sameBinding ? {} : { model:binding }),
    ...(data.get('public_duty').trim() !== (bot.public_duty || '') ? {public_duty:data.get('public_duty').trim()} : {}),
    ...(data.get('role_id') !== role ? { role_id:data.get('role_id') || null } : {}),
  });
}

function bindBotEditorFields(settings) {
  const form = $('#modal-form'), levels = $('#bot-thinking-levels', form);
  const updateVisibility = () => {
    const mode = form.elements.model_mode.value;
    for (const el of $$('[data-model-conn]', form)) el.hidden = !['follow_connection','custom'].includes(mode);
    for (const el of $$('[data-model-custom]', form)) el.hidden = mode !== 'custom';
  };
  const updateLevels = () => {
    const entry = settings.connections.find(item => item.id === form.elements.connection_id.value);
    const known = !form.elements.model_id.value.trim() || form.elements.model_id.value.trim() === entry?.model;
    const values = globalThis.SummonModels.thinkingChoices(known ? entry?.thinkingLevels : undefined, form.elements.thinking_level.value);
    levels.replaceChildren(...values.map(value => new Option(value === 'off' ? '关闭思考' : value, value)));
  };
  form.elements.model_mode.addEventListener('change', updateVisibility);
  form.elements.connection_id.addEventListener('change', updateLevels);
  form.elements.model_id.addEventListener('input', updateLevels);
  updateVisibility();
  updateLevels();
}

export async function openBotEdit(bot) {
  if (!bot) return;
  const model = bot.model && typeof bot.model === 'object' ? bot.model : null;
  const initialMode = !model ? 'none' : model.mode === 'follow_default' ? 'follow_default' : model.mode === 'follow_connection' ? 'follow_connection' : 'custom';
  const path = '/api/bots/' + encodeURIComponent(bot.id);
  const settings = await api('/api/model-settings').catch(() => ({ connections:[] }));
  const { html, role } = botEditorFields(bot, model, initialMode, settings);
  openModal('编辑 Bot', '', html, data => saveBotEdit(bot, path, role, data));
  bindBotEditorFields(settings);
}

const ENGINE_DISPLAY_NAMES = { pi: 'Pi 会话', exec: '本机命令', agy: 'Antigravity (AGY)', codex: 'Codex', opencode: 'OpenCode (ACP)', 'claude-code': 'Claude Code', 'grok-build': 'Grok Build' };
export const executionLabel = item => item.kind === 'conversation'
  ? '内部对话'
  : (ENGINE_DISPLAY_NAMES[item.engine] || (state.engines || []).find(e => e.id === item.engine)?.name || item.engine || '执行会话');
export const executionError = item => [item.last_error?.exit_code != null ? `退出码 ${item.last_error.exit_code}` : null, item.last_error?.code, item.last_error?.message].filter(Boolean).join(' · ');

export function renderBotControls(bot) {
  if (bot.archived_at) {
    return `<button class="secondary-button" data-action="restore-bot" data-id="${esc(bot.id)}">恢复归档</button>
      ${bot.deletable ? `<button class="text-button" data-action="delete-bot" data-id="${esc(bot.id)}">彻底删除</button>` : ''}`;
  }
  return `<button class="secondary-button" data-action="toggle-bot" data-id="${esc(bot.id)}">${bot.enabled ? '暂停 Bot' : '恢复 Bot'}</button>
    ${bot.archivable ? `<button class="text-button" data-action="archive-bot" data-id="${esc(bot.id)}">归档</button>` : ''}
    ${bot.deletable ? `<button class="text-button" data-action="delete-bot" data-id="${esc(bot.id)}">删除</button>` : ''}`;
}

export function editWorkspace(item) {
  const canPick = Boolean(window.SummonDesktop?.pickDirectory);
  const body = field('目录名称','name',item?.name || '',{ required:true }) + field('绝对路径','path',item?.path || '',{ required:true,placeholder:'D:/projects/example' }) +
    (canPick ? '<div style="margin:-4px 0 8px"><button type="button" class="secondary-button small-button" data-action="pick-workspace-dir">选择本地文件夹…</button></div>' : '') +
    `<label class="checkbox-line"><input type="checkbox" name="write" ${item ? (item.write === true ? 'checked' : '') : 'checked'}>允许执行器写入</label>`;
  openModal(item ? '编辑执行目录' : '登记执行目录','',body,async data => {
    await api('/api/workspaces' + (item ? '/' + encodeURIComponent(item.id) : ''),item ? 'PATCH' : 'POST',{
      name:data.get('name').trim(),path:data.get('path').trim(),write:data.has('write'),...(item ? { revision:item.revision } : {}),
    });
  });
}

export async function checkWorkEngine(engineId) {
  if (!engineId) return;
  const result = await api(`/api/engines/${encodeURIComponent(engineId)}/check`, 'POST', { wake: true });
  ui.returnToSettingsTab = null;
  const modal = $('#modal');
  if (modal?.open) await closeModal(modal);
  toast(`已通知 Summon 主控自检「${result?.engine?.name || engineId}」`);
  if (result?.room_id) {
    ui.view = 'chat';
    ui.roomId = result.room_id;
    await loadCurrent();
    render();
  }
}

export async function openEngineFileModal(engineId, relPath) {
  const engine = (state.engines || []).find(item => item.id === engineId);
  const file = await api(`/api/engines/${encodeURIComponent(engineId)}/file?path=${encodeURIComponent(relPath)}`);
  const title = `${engine?.name || engineId} · ${relPath}`;
  openModal(title, '', `<p class="subtle" style="margin:0 0 8px">${esc(relPath)}</p>` +
    field('文件内容', 'content', file.content || '', { type: 'textarea', rows: 14 }), async data => {
    await api(`/api/engines/${encodeURIComponent(engineId)}/file`, 'PUT', { path: relPath, content: data.get('content') });
    toast(`已保存 ${relPath}`);
  });
}

export async function openEngineFilesModal(engineId) {
  const engine = await api(`/api/engines/${encodeURIComponent(engineId)}`);
  const files = Array.isArray(engine.files) ? engine.files : [];
  const metaHtml = `<p class="subtle" style="margin:0 0 10px;font-size:12.5px">CLI：<code>${esc(engine.command || '—')}</code>${engine.detected_path ? `（${esc(engine.detected_path)}）` : '（未检测到）'}</p>`;
  const rows = files.map(file => `<div class="pin-row">
    <button type="button" class="profile-record record-button" data-action="open-engine-file" data-engine-id="${esc(engine.id)}" data-path="${esc(file.path)}">
      <strong>${esc(file.path)}</strong><small>${Math.max(1, Math.round((file.size || 0) / 1024 * 10) / 10)} KB</small>
    </button></div>`).join('');
  openModal(`工作引擎文件 · ${engine.name || engine.id}`, engine.summary || '', metaHtml + (rows || '<p class="panel-empty">暂无文件</p>'));
}

export async function openBotFolderFileModal(botId, relPath = null) {
  const bot = botById(botId) || (state.archivedBots || []).find(item => item.id === botId);
  if (!bot) return;
  let initialContent = '';
  if (relPath) {
    const file = await api(`/api/bots/${encodeURIComponent(botId)}/file?path=${encodeURIComponent(relPath)}`);
    initialContent = file.content || '';
  }
  const title = relPath ? `${bot.name} · ${relPath}` : `新增 Bot 文件 · ${bot.name}`;
  const pathField = relPath
    ? `<p class="subtle" style="margin:0 0 8px">${esc(relPath)}</p>`
    : field('文件路径（相对 Bot 目录）', 'path', 'skills/', { required: true, placeholder: '例如 skills/guide.md 或 scripts/run.mjs' });
  openModal(title, '', pathField + field('文件内容', 'content', initialContent, { type: 'textarea', rows: 14 }), async data => {
    const targetPath = relPath || data.get('path').trim();
    await api(`/api/bots/${encodeURIComponent(botId)}/file`, 'PUT', { path: targetPath, content: data.get('content') });
    ui.botDetails?.delete(`${activeNodeId()}:${botId}`);
    toast(`已保存 ${targetPath}`);
  });
}

export function renderBotFolderSection(bot) {
  if (!bot) return '';
  const detail = ui.botDetails?.get(`${activeNodeId()}:${bot.id}`);
  const files = Array.isArray(bot.folder_files) ? bot.folder_files : (Array.isArray(detail?.folder_files) ? detail.folder_files : []);
  const rows = files.map(file => `<div class="pin-row">
    <button type="button" class="profile-record record-button" data-action="open-bot-folder-file" data-bot-id="${esc(bot.id)}" data-path="${esc(file.path)}">
      <strong>${esc(file.path)}</strong><small>${Math.max(1, Math.round((file.size || 0) / 1024 * 10) / 10)} KB</small>
    </button></div>`).join('');
  return `<div class="profile-section-heading" style="margin-top:14px"><span>Bot 目录文件（skills / scripts / memory）</span>
    ${!bot.archived_at ? `<button type="button" class="icon-button" data-action="new-bot-folder-file" data-bot-id="${esc(bot.id)}" aria-label="新增 Bot 文件">${icon('plus', 18)}</button>` : ''}</div>
    ${rows || '<p class="panel-empty">暂无目录文件</p>'}`;
}

export async function openFileEdit(before, space) {
  let content = before?.content ?? '';
  for (let cursor = before?.next_cursor; cursor;) {
    const query = new URLSearchParams({ cursor, revision: String(before.revision) });
    const page = await api(filePath(before.id) + '?' + query);
    if (page.revision !== before.revision || typeof page.content !== 'string') throw new Error('未能读取完整资料，请重新打开后编辑。');
    content += page.content;
    cursor = page.next_cursor;
  }
  const writableRooms = [...(state.rooms || []), ...(state.shelvedRooms || [])];
  const spaces = [...writableRooms.map(room => ({ value:refKey(room.ref), label:room.name })),
    ...state.bots.map(bot => ({ value:refKey({ kind:'bot', id:bot.id }), label:bot.name + ' 的私有资料' }))];
  const scope = before?.space ?? space ?? (ui.roomId ? roomRef(ui.roomId) : null);
  if (!before && !spaces.length) { toast('先创建会话或 Bot。'); return; }
  if (!before && scope && !spaces.some(s => s.value === refKey(scope))) {
    toast('当前会话已停用封存或不可写入资料，请先移出停用。', true);
    return;
  }
  openModal(before ? '编辑资料' : '新增资料', '', (before ? '' : selectField('资料空间','space',spaces,refKey(scope))) +
    (before ? `<p>${esc(before.path)}</p>` : field('文件路径','path','',{ required:true, placeholder:'例如 notes.md' })) +
    field('正文','content',content,{ type:'textarea',rows:8 }), async data => {
    const [kind,id] = before ? [before.space.kind,before.space.id] : JSON.parse(data.get('space'));
    const path = before?.path ?? data.get('path').trim();
    const saved = await api('/api/files','POST',{ space:{ kind,id }, path, content_or_source:data.get('content'),
      ...(before ? { revision:before.revision, sources:before.sources } : {}) });
    if (before && ui.view === 'overview') globalThis.SummonCanvasOverview.focusFile(saved.id);
  });
}
