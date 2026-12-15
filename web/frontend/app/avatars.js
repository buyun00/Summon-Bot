import { api, refresh, refreshOpenSettingsBody, render, scheduleRefresh, toast } from './commands.js';
import { $, esc, icon } from './dom.js';
import { botActivity, botAvatar, face, renderUserAvatar, saveLocalProfile, userProfileErrorMessage } from './identity.js';
import { captureMotion, closeModal, hydrateMotion, showModal } from './modals.js';
import { botById, isArchivedRoom, isSummonHubRoom, profileBot, state, ui } from './state.js';
import { roomWorkingBotIds } from './work-state.js';

const avatarSaves = new Map();

export function avatar(id, large = false, key = '', motionOverride = null) {
  const size = typeof large === 'number' ? large : large ? 104 : 60;
  if (id === 'user') return renderUserAvatar(size);
  if (!botById(id)) return `<span class="system-avatar" style="width:${size}px;height:${size}px">${icon(String(id).startsWith('executor:') ? 'computer' : 'event', Math.round(size * .5))}</span>`;
  const motion = motionOverride ?? (key ? (botActivity(botById(id)).motion || 'idle') : 'idle');
  return `<span class="bot-avatar" style="width:${size}px;height:${size}px" aria-hidden="true">${face(botAvatar(id), size, { key, static: !key, identity: `bot:${id}`, state: motion })}</span>`;
}
function isOpenChatRoom(room) {
  if (!room?.id || ui.view !== 'chat' || ui.creatingRoom) return false;
  const activeNodeId = window.SummonHub?.state?.activeNodeId || '';
  const sameNode = !room._nodeId || room._nodeId === activeNodeId;
  return sameNode && room.id === ui.roomId;
}
export function groupAvatar(room, size = 96, key = '') {
  const bots = (room?.members || []).filter(id => botById(id));
  const workingIds = key ? roomWorkingBotIds(room) : new Set();
  const allowMotion = Boolean(key && !isArchivedRoom(room));
  if (isSummonHubRoom(room)) {
    const specialists = bots.filter(id => botById(id)?.role_id !== 'eggbot');
    if (specialists.length === 1) {
      const leadId = specialists[0];
      const isWorking = workingIds.has(leadId);
      const faceKey = allowMotion ? `${key}:${leadId}` : '';
      const liveKey = faceKey && (isWorking || window.SummonAvatars?.has?.(faceKey)) ? faceKey : '';
      return `<span class="group-avatar is-hub-avatar" data-count="1" style="width:${size}px;height:${size}px"><span class="group-face pos-0${isWorking ? ' is-working' : ''}">${avatar(leadId, size, liveKey, allowMotion && isWorking ? 'work' : 'idle')}</span></span>`;
    }
  }
  let members = (bots.length ? bots : (room?.members || []).filter(id => id === 'user')).slice(0, 4);
  if (bots.length > 4 && workingIds.size) {
    const missingWorking = bots.slice(4).filter(id => workingIds.has(id));
    if (missingWorking.length) {
      const next = [...members];
      let slot = next.length - 1;
      for (const wid of missingWorking) {
        while (slot >= 0 && workingIds.has(next[slot])) slot--;
        if (slot < 0) break;
        next[slot--] = wid;
      }
      members = next;
    }
  }
  if (!members.length) return `<span class="group-avatar group-avatar-empty" style="width:${size}px;height:${size}px">${icon('chat', Math.round(size * .6))}</span>`;
  return `<span class="group-avatar" data-count="${members.length}" style="width:${size}px;height:${size}px">${members.map((id, index) => {
    const isWorking = workingIds.has(id);
    const faceKey = allowMotion && botById(id) ? `${key}:${id}` : '';
    const liveKey = faceKey && (isWorking || window.SummonAvatars?.has?.(faceKey)) ? faceKey : '';
    return `<span class="group-face pos-${index}${isWorking ? ' is-working' : ''}">${avatar(id, members.length === 1 ? size : Math.round(size * .64), liveKey, allowMotion && isWorking ? 'work' : 'idle')}</span>`;
  }).join('')}</span>`;
}

export function handleAvatarAction(action, element) {
  if (action === 'avatar-greet') return window.SummonAvatars?.greet(element);
  if (action === 'edit-avatar') {
    ui.avatarSelectionRevision++;
    ui.avatarEditing = !ui.avatarEditing;
    ui.avatarDraft = { ...botAvatar(profileBot()) };
    ui.avatarTab = 'bot';
    return render();
  }
  if (action === 'avatar-tab') {
    ui.avatarTab = element.dataset.tab;
    return render();
  }
  if (action === 'avatar-save-retry') return persistAvatar();
  if (['avatar-shape','avatar-template','avatar-random','avatar-reset'].includes(action)) {
    ui.avatarSelectionRevision++;
    if (action === 'avatar-shape') ui.avatarDraft = { ...ui.avatarDraft,shape:element.dataset.shape,image:null };
    if (action === 'avatar-template') {
      const template = window.SummonAvatars.templates.find(item => item.id === element.dataset.template);
      if (template) { const { id,name,...palette } = template; ui.avatarDraft = { ...ui.avatarDraft,...palette,image:null }; }
    }
    if (action === 'avatar-random') {
      const { shapes,colors } = window.SummonAvatars;
      ui.avatarDraft = { ...ui.avatarDraft,shape:shapes[Math.floor(Math.random() * shapes.length)].id,color:colors[Math.floor(Math.random() * colors.length)],image:null };
    }
    if (action === 'avatar-reset') ui.avatarDraft = window.SummonAvatars.defaults(profileBot()?.id,0);
    return updateAvatarPicker(element.dataset.mode || 'edit');
  }
}

async function changeAvatarInput(input) {
  const key = input.dataset.avatarCustom;
  if (key) {
    if (!['color', 'secondary', 'ink', 'paper'].includes(key)) return;
    ui.avatarSelectionRevision++;
    ui.avatarDraft = { ...ui.avatarDraft, [key]: input.value, image: null };
    if (input.dataset.mode === 'create') {
      const root = $('#create-avatar-preview');
      root.innerHTML = face(ui.avatarDraft, 144, { key: 'slot:create-preview', preview: true });
      hydrateMotion(root);
    } else {
      await persistAvatar();
    }
    return;
  }
  const file = input.files?.[0], botId = profileBot()?.id;
  if (!file || !botId) return;
  const revision = ++ui.avatarSelectionRevision;
  try {
    const source = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('无法读取图片。')); reader.readAsDataURL(file); });
    const img = await new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error('无法打开这张图片。')); image.src = source; });
    const canvas = document.createElement('canvas'), ratio = Math.min(1, 256 / Math.max(img.width, img.height));
    canvas.width = Math.max(1, Math.round(img.width * ratio)); canvas.height = Math.max(1, Math.round(img.height * ratio));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL('image/png');
    if (image.length > 400000) throw new Error('这张图片缩放后仍然过大，请选择较小的图片。');
    if (profileBot()?.id !== botId || !ui.avatarEditing || revision !== ui.avatarSelectionRevision) return;
    ui.avatarDraft = { ...ui.avatarDraft, image }; if (await persistAvatar()) toast('头像已更新');
  } catch (error) { if (revision === ui.avatarSelectionRevision) toast(error.message, true); }
}

export function renderAvatarPicker(mode = 'create') {
  const selected = window.SummonAvatars.normalize(ui.avatarDraft || botAvatar(profileBot())), tab = ui.avatarTab || 'bot';
  const save = mode === 'edit' ? avatarSaves.get(profileBot()?.id) : null;
  const saveStatus = save?.error ? `<div class="avatar-save-status error" role="status">头像尚未保存<button type="button" data-action="avatar-save-retry">重试</button><small>${esc(save.error)}</small></div>` : save && (save.running || save.savedVersion !== save.version) ? '<div class="avatar-save-status" role="status">正在保存…</div>' : mode === 'edit' ? '<div class="avatar-save-status" aria-hidden="true"></div>' : '';
  const picker = `<div class="shape-grid">${window.SummonAvatars.shapes.map(shape => `<button type="button" class="shape-choice ${selected.shape === shape.id && !selected.image ? 'selected' : ''}" data-action="avatar-shape" data-shape="${shape.id}" data-mode="${mode}" aria-label="${shape.label}" aria-pressed="${selected.shape === shape.id}">${face({ ...selected, shape: shape.id, image: null }, 52, { static: true })}<small>${shape.label}</small></button>`).join('')}</div><div class="avatar-palettes">${window.SummonAvatars.templates.map(p => `<button type="button" data-action="avatar-template" data-template="${p.id}" data-mode="${mode}" title="${p.name}" aria-label="${p.name}" aria-pressed="${selected.color === p.color && selected.secondary === p.secondary}" style="background:linear-gradient(135deg,${p.color} 82%,${p.secondary} 82%)">${p.name}</button>`).join('')}</div><details class="avatar-custom" ${ui.avatarCustomOpen ? 'open' : ''}><summary>自定义颜色</summary>${[['color','纸片颜色'],['secondary','衬纸颜色'],['ink','边线颜色'],['paper','眼睛留白']].map(([key,label])=>`<label>${label}<input type="color" data-avatar-custom="${key}" data-mode="${mode}" value="${selected[key]}"></label>`).join('')}</details>`;

  return `${saveStatus}<div class="avatar-picker ${mode === 'create' ? 'create-picker' : ''}">${mode === 'edit' ? `<div class="avatar-tabs">${[{ id: 'bot', label: 'Bot' }, { id: 'generate', label: '生成' }, { id: 'upload', label: '上传' }].map(item => `<button type="button" class="${tab === item.id ? 'active' : ''}" data-action="avatar-tab" data-tab="${item.id}">${item.label}</button>`).join('')}<button class="avatar-reset" type="button" data-action="avatar-reset">重置</button></div>` : ''}${mode === 'create' || tab === 'bot' ? picker : tab === 'generate' ? `<div class="avatar-tool"><p>随机组合造型与颜色</p><button class="secondary-button" data-action="avatar-random" type="button">${icon('spark', 18)}生成一个造型</button></div>` : `<div class="avatar-tool"><p>使用自己的图片</p><label class="upload-label" for="avatar-upload">${icon('upload', 23)}选择图片</label><input id="avatar-upload" type="file" accept="image/*" hidden><small>所选图片将缩放为头像</small></div>`}</div>`;
}
export function openCreateBot() {
  window.SummonAvatars?.release('slot:create-preview');
  ui.avatarSelectionRevision++;
  ui.avatarEditing = false;
  ui.avatarCustomOpen = false;
  ui.avatarDraft = window.SummonAvatars.normalize({ shape: 'cercle',color:'#7D824B' });
  ui.menu = null; render();
  const modal = $('#modal'); captureMotion($('#modal-content')); modal.classList.remove('settings-modal'); modal.classList.add('create-bot-modal');
  $('#modal-content').innerHTML = `<div class="modal-header"><h2>创建新 Bot</h2><button class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close', 24)}</button></div><form id="modal-form" class="create-bot-form"><div class="create-bot-body"><button type="button" id="create-avatar-preview" class="create-avatar-preview" data-action="avatar-greet" aria-label="和 Bot 打招呼">${face(ui.avatarDraft, 144, { key: 'slot:create-preview', identity: 'create-preview', preview: true, intro: true, followPointer: true })}</button><input id="create-bot-name" name="name" placeholder="给你的 Bot 起个名字" aria-label="Bot 名字" required maxlength="100" autocomplete="off"><div class="create-picker-scroll"><div id="create-avatar-picker">${renderAvatarPicker('create')}</div><div class="form-error" role="alert"></div></div></div><div class="modal-footer"><button class="secondary-button" type="button" data-action="close-modal">取消</button><button id="create-bot-submit" class="primary-button" type="submit" disabled>创建</button></div></form>`;
  $('#modal-form').onsubmit = async event => {
    event.preventDefault(); const form = event.target, button = $('#create-bot-submit', form), name = $('#create-bot-name', form).value.trim(), avatar = { ...ui.avatarDraft }; if (!name) return;
    button.disabled = true; $('.form-error', event.target).textContent = '';
    try { const bot = await api('/api/bots', 'POST', { name, instructions:'', avatar }); const ownsDialog = modal.open && $('#modal-form') === form; if (ownsDialog) await closeModal(modal); const stillOwns = $('#modal-form') === form; if (ownsDialog && stillOwns) ui.avatarDraft = null; await refresh(); toast(`${bot.name} 已创建`); }
    catch (error) { if (form.isConnected) $('.form-error', form).textContent = error.message; else toast(error.message, true); } finally { button.disabled = false; }
  };
  showModal(modal);
  if (!matchMedia('(pointer:coarse)').matches) $('#create-bot-name').focus({ preventScroll: true });
}
async function persistAvatar() {
  const bot = profileBot(); if (!bot) return;
  const botId = bot.id;
  let entry = avatarSaves.get(botId);
  if (!entry) { entry = { version: 0, savedVersion: 0, running: false, error: null, target: null }; avatarSaves.set(botId, entry); }
  entry.target = { ...ui.avatarDraft }; entry.version++; entry.error = null;
  bot.avatar = { ...entry.target }; render();
  if (entry.running) return entry.promise;
  entry.running = true;
  entry.promise = (async () => {
    while (entry.savedVersion !== entry.version) {
      const version = entry.version, target = { ...entry.target };
      try {
        const saved = await api(`/api/bots/${encodeURIComponent(botId)}`, 'PATCH', { avatar: target });
        entry.savedVersion = version;
        if (version === entry.version) {
          const current = botById(botId); if (current) Object.assign(current, saved);
          if (profileBot()?.id === botId && ui.avatarEditing) ui.avatarDraft = { ...saved.avatar };
        }
      } catch (error) {
        if (version !== entry.version) continue;
        entry.error = error.message; toast(`头像未保存：${error.message}`, true); break;
      }
    }
    entry.running = false;
    if (!entry.error && entry.savedVersion === entry.version) scheduleRefresh();
    render();
    return !entry.error;
  })();
  return entry.promise;
}
function updateAvatarPicker(mode) {
  if (mode === 'create') { const root = $('#modal-content'), motion = captureMotion(root); $('#create-avatar-preview').innerHTML = face(ui.avatarDraft, 144, { key: 'slot:create-preview', identity: 'create-preview', preview: true, followPointer: true }); $('#create-avatar-picker').innerHTML = renderAvatarPicker('create'); hydrateMotion(root, motion); }
  else return persistAvatar();
}

async function onAvatarEditorChange(event) {
  if (event.target.dataset.action === 'upload-owner-avatar') {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || ui.userProfileSaving) return;
    if (!ui.protocolReady) {
      toast('服务尚未连接，请稍后再试', true);
      return;
    }
    ui.userProfileSaving = true;
    refreshOpenSettingsBody();
    try {
      const source = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('无法读取图片，请换一张重试'));
        reader.readAsDataURL(file);
      });
      const img = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('无法打开这张图片，请换一张重试'));
        image.src = source;
      });
      const canvas = document.createElement('canvas');
      canvas.width = 512;
      canvas.height = 512;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('浏览器暂不支持图片处理，请换个浏览器重试');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 512, 512);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const cropSize = Math.min(img.width, img.height);
      const sx = Math.floor((img.width - cropSize) / 2);
      const sy = Math.floor((img.height - cropSize) / 2);
      ctx.drawImage(img, sx, sy, cropSize, cropSize, 0, 0, 512, 512);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      if (!dataUrl.startsWith('data:image/jpeg;base64,')) throw new Error('图片格式转换失败，请换一张图片');
      if (window.SummonHub?.state?.authenticated) {
        await window.SummonHub.uploadAvatar(dataUrl);
        const fresh = await api('/api/user-profile').catch(() => null);
        if (fresh) state.userProfile = fresh;
      } else {
        const saved = await api('/api/user-profile/avatar', 'PUT', { dataUrl });
        state.userProfile = saved;
      }
      saveLocalProfile({ localAccepted: true });
      ui.lastSidebarHtml = null;
      ui.lastMainHtml = null;
      render();
      toast('头像已更新');
    } catch (error) {
      toast(userProfileErrorMessage(error, '头像上传失败，请换一张图片重试'), true);
    } finally {
      ui.userProfileSaving = false;
      refreshOpenSettingsBody();
    }
    return;
  }
  if (event.target.dataset.hubSelect === 'active-node') {
    const nextId = event.target.value;
    if (nextId && window.SummonHub) await window.SummonHub.switchNode(nextId);
    return;
  }
  if (event.target.dataset.avatarCustom || event.target.id === 'avatar-upload') return changeAvatarInput(event.target);
}

export function installAvatarEditor() {
  document.addEventListener('change', onAvatarEditorChange);
}
