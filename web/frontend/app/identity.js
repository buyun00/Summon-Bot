import { esc } from './dom.js';
import { stripMarkdown } from './markdown.js';
import { botById, currentBot, roomById, state, ui } from './state.js';

const localProfileKey = 'summon:local-profile:v1';

function readLocalProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(localProfileKey) || '{}');
    return {
      name: typeof raw.name === 'string' ? raw.name.trim().slice(0, 32) : '',
      avatar: typeof raw.avatar === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/i.test(raw.avatar) ? raw.avatar : '',
      localAccepted: Boolean(raw.localAccepted),
    };
  } catch {
    return { name: '', avatar: '', localAccepted: false };
  }
}

export function saveLocalProfile(patch) {
  const next = { ...readLocalProfile(), ...patch };
  try { localStorage.setItem(localProfileKey, JSON.stringify(next)); } catch {}
  return next;
}

export function serverUserProfile() {
  const raw = state.userProfile;
  if (!raw || typeof raw !== 'object') return null;
  const displayName = typeof raw.displayName === 'string' ? raw.displayName.trim() : '';
  const avatarVersion = Number.isSafeInteger(raw.avatarVersion) && raw.avatarVersion > 0 ? raw.avatarVersion : 0;
  const rawPath = typeof raw.avatarPath === 'string' && raw.avatarPath.startsWith('/api/user-profile/avatar') ? raw.avatarPath : '';
  const avatarPath = rawPath
    ? (rawPath.includes('v=') ? rawPath : `${rawPath}${rawPath.includes('?') ? '&' : '?'}v=${avatarVersion}`)
    : null;
  return { displayName, avatarPath, avatarVersion };
}

function userProfileAvatarUrl(profile = serverUserProfile()) {
  if (!profile?.avatarPath) return '';
  return window.SummonHub?.apiPath?.(profile.avatarPath) || profile.avatarPath;
}

export function userProfileErrorMessage(error, fallback = '操作失败，请稍后重试') {
  const msg = typeof error?.message === 'string' ? error.message.trim() : '';
  return msg || fallback;
}

export function ownerIdentity() {
  const hubState = window.SummonHub?.state;
  const signedIn = Boolean(hubState?.authenticated && hubState?.user);
  const hubUser = signedIn ? hubState.user : null;
  const profile = readLocalProfile();
  const serverProfile = serverUserProfile();
  const cloudName = String(hubUser?.displayName || hubUser?.username || '').trim();
  const serverName = serverProfile?.displayName || '';
  const name = (signedIn ? (cloudName || serverName) : serverName) || cloudName || state.user?.name || state.owner?.name || '用户';
  const hasCustomName = Boolean(name && name !== '用户');
  const sidebarLabel = hasCustomName
    ? name
    : (signedIn ? (cloudName || serverName || '用户') : (profile.localAccepted ? (serverName || '用户') : '登录'));
  const cloudAvatar = hubUser?.avatarUrl || '';
  const localAvatar = userProfileAvatarUrl(serverProfile);
  const customAvatar = signedIn ? (cloudAvatar || localAvatar) : localAvatar;
  return {
    signedIn,
    username: hubUser?.username || '',
    name,
    sidebarLabel,
    customAvatar,
    hasServerAvatar: Boolean(customAvatar),
    localAccepted: profile.localAccepted,
  };
}

export function renderUserAvatar(size) {
  const identity = ownerIdentity();
  if (identity.customAvatar) {
    return `<img class="user-avatar" src="${esc(identity.customAvatar)}" width="${size}" height="${size}" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover" alt="" aria-hidden="true">`;
  }
  if (identity.signedIn || (identity.name && identity.name !== '用户' && identity.name !== '本地账户')) {
    const ch = [...(identity.name || identity.username || 'U')][0]?.toUpperCase() || 'U';
    const fontSize = Math.max(11, Math.round(size * 0.44));
    return `<span class="user-avatar is-initial" style="width:${size}px;height:${size}px;font-size:${fontSize}px" aria-hidden="true">${esc(ch)}</span>`;
  }
  const iconSize = Math.max(14, Math.round(size * 0.56));
  return `<span class="user-avatar is-guest" style="width:${size}px;height:${size}px" aria-hidden="true"><svg viewBox="0 0 24 24" width="${iconSize}" height="${iconSize}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.2" r="3.6"/><path d="M5.2 19.2c.9-3.2 3.5-5 6.8-5s5.9 1.8 6.8 5"/></svg></span>`;
}

export function botAvatar(botOrId) {
  const bot = typeof botOrId === 'string' ? botById(botOrId) : botOrId;
  const index = Math.max(0, state.bots.findIndex(item => item.id === bot?.id));
  return window.SummonAvatars.normalize({ ...window.SummonAvatars.defaults(bot?.id || '', index), ...(bot?.avatar || {}) });
}

export function face(config, size = 60, options = {}) { return window.SummonAvatars ? window.SummonAvatars.render(config, size, options) : `<span class="face-fallback" style="width:${size}px;height:${size}px;background:${esc(config?.color || '#959595')}"></span>`; }

export function nameOf(id) { return id === 'user' ? ownerName() : botById(id)?.name || (['system', 'platform'].includes(id) ? 'Summon 平台' : id || 'Summon 平台'); }

export function currentAccent() { const bot = currentBot() || (roomById(ui.roomId)?.members || []).map(id => botById(id)).find(Boolean); return bot ? botAvatar(bot).color : '#222222'; }
export function ownerName() { return ownerIdentity().name; }

export function messagePreview(message) {
  if (message?.card) {
    const c = message.card;
    return stripMarkdown(c.summary || c.title || message.content || '动态') || '动态';
  }
  return stripMarkdown(message?.content)
    || stripMarkdown(message?.prompt?.title)
    || stripMarkdown(message?.prompt?.questions?.[0]?.label)
    || message?.attachments?.map(file => file.name).join('、')
    || (message?.references?.length ? '共享了引用' : '消息');
}

export function botActivity(bot) {
  if (!bot) return { kind:'idle', text:'在线', motion:'idle' };
  if (bot.enabled === false || bot.activity === 'paused') return { kind:'paused', text:'已暂停', motion:'sleep' };
  const execution = [...state.executions, ...(ui.roomExecutions || [])].find(item =>
    (item.bot_id === bot.id || item.execution_actor?.id === bot.id) && ['running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input'].includes(item.status));
  if (execution || bot.activity === 'working') {
    const needsInput = execution && ['needs_input', 'awaiting_input'].includes(execution.status);
    return { kind:'running', text: needsInput ? '等待输入' : '工作中', motion:'work' };
  }
  if (bot.activity === 'error') return { kind:'error', text:'运行异常', motion:'failed' };
  return { kind:'idle', text:'在线', motion:'idle' };
}
