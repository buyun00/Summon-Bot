import { hub, hubRequest, flushSession, teardown } from './lite-transport.js';
import { escapeHubText } from './lite-hub-views.js';

export function closeAuthOverlay() {
  hub.authScreenOpen = false;
  document.getElementById('summon-hub-auth-overlay')?.remove();
}

export function openAuthOverlay({ mode = 'login', initialError = '' } = {}) {
  hub.authScreenOpen = true;
  hub.authMode = mode;
  let root = document.getElementById('summon-hub-auth-overlay');
  if (!root) {
    root = document.createElement('div');
    root.id = 'summon-hub-auth-overlay';
    root.className = 'hub-auth-overlay';
    document.body.appendChild(root);
  }
  const isReg = mode === 'register';
  root.innerHTML = `<div class="hub-auth-card" role="dialog" aria-modal="true" aria-label="${isReg ? '注册 Summon Bot 账号' : '登录 Summon Bot Lite'}">
      <div class="hub-auth-head">
        <div>
          <h1>Summon Bot Lite</h1>
          <p>登录中枢账号，连接并操控你名下的在线工作电脑。</p>
        </div>
        <button type="button" class="secondary-button small-button lite-update-entry" data-action="open-settings" data-tab="updates">检查更新</button>
      </div>
      <div class="hub-auth-tabs" role="tablist">
        <button type="button" role="tab" aria-selected="${!isReg}" class="${!isReg ? 'active' : ''}" data-hub-action="auth-tab" data-mode="login">账号登录</button>
        <button type="button" role="tab" aria-selected="${isReg}" class="${isReg ? 'active' : ''}" data-hub-action="auth-tab" data-mode="register">邀请码注册</button>
      </div>
      <form class="hub-auth-form" id="hub-auth-form">
        ${isReg ? `<label class="hub-field"><span>邀请码</span><input name="inviteCode" required autocomplete="off" placeholder="例如 SUMMON-XXXX-XXXX-XXXX"></label>` : ''}
        <label class="hub-field"><span>用户名</span><input name="username" required autocomplete="username" placeholder="2–32 位字母或数字"></label>
        ${isReg ? `<label class="hub-field"><span>显示名称（可选）</span><input name="displayName" autocomplete="name" placeholder="你的昵称"></label>` : ''}
        <label class="hub-field"><span>密码</span><input name="password" type="password" required autocomplete="${isReg ? 'new-password' : 'current-password'}" placeholder="${isReg ? '至少 8 位密码' : '输入密码'}"></label>
        <p class="hub-auth-error" id="hub-auth-error" role="alert" ${initialError ? '' : 'hidden'}>${escapeHubText(initialError)}</p>
        <button type="submit" class="primary-button hub-auth-submit">${isReg ? '注册并连接' : '登录'}</button>
      </form>
    </div>`;

  const form = root.querySelector('#hub-auth-form');
  form.onsubmit = async event => {
    event.preventDefault();
    const errEl = root.querySelector('#hub-auth-error');
    const submitBtn = root.querySelector('.hub-auth-submit');
    errEl.hidden = true;
    submitBtn.disabled = true;
    const fd = new FormData(form);
    const payload = Object.fromEntries(fd.entries());
    try {
      const endpoint = isReg ? '/hub/auth/register' : '/hub/auth/login';
      const res = await hubRequest(endpoint, 'POST', payload, { authEndpoint: true });
      await applyAuthResult(res);
    } catch (error) {
      errEl.textContent = error.message || '登录失败，请检查账号信息或网络连接后重试';
      errEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  };
}

export async function applyAuthResult(res) {
  const user = res?.user;
  if (!user?.id) {
    throw new Error('中枢未返回有效的账户会话');
  }
  await flushSession();
  teardown();
  const rememberedNode = window.SummonLiteScope?.getActiveNodeForUser?.(user.id) || null;
  window.SummonLiteScope?.beginReloadTransition?.({ userId: user.id, nodeId: rememberedNode });
}

export async function loadInvites() {
  if (!hub.authenticated || hub.user?.role !== 'admin') return;
  try {
    const data = await hubRequest('/hub/admin/invites');
    hub.invites = data.invites || [];
    hub.invitesLoaded = true;
    hub.callbacks?.onNodesUpdated?.();
  } catch {}
}

let logoutBusy = false;

export function closeLogoutErrorOverlay() {
  document.getElementById('summon-hub-logout-error-overlay')?.remove();
}

function openLogoutErrorOverlay(detailMessage) {
  let root = document.getElementById('summon-hub-logout-error-overlay');
  if (!root) {
    root = document.createElement('div');
    root.id = 'summon-hub-logout-error-overlay';
    root.className = 'hub-auth-overlay';
    document.body.appendChild(root);
  }
  const detail = String(detailMessage || '未能删除本机登录凭据，请检查系统凭据存储权限后重试。').trim();
  root.innerHTML = `<div class="hub-auth-card" role="alertdialog" aria-modal="true" aria-label="本机退出未完成">
      <div class="hub-auth-head">
        <div>
          <h1>本机退出未完成</h1>
          <p>${escapeHubText(detail)}</p>
        </div>
      </div>
      <div class="lite-preview-actions" style="justify-content:flex-end;margin-top:18px">
        <button type="button" class="secondary-button" data-hub-action="dismiss-logout-error">暂不退出</button>
        <button type="button" class="primary-button" data-hub-action="logout">重试退出</button>
      </div>
    </div>`;
}

export async function logoutAccount() {
  if (logoutBusy || window.SummonLiteScope?.isFreezing?.()) return false;
  logoutBusy = true;
  for (const b of document.querySelectorAll('[data-hub-action="logout"]')) b.disabled = true;
  try {
    await flushSession();
    let res;
    try {
      res = await fetch('/hub/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: '{}',
        cache: 'no-store',
      });
    } catch (err) {
      const msg = err?.message ? `本机退出未完成：${err.message}` : '本机退出未完成：无法确认本机登录凭据是否已清除，请重试。';
      openLogoutErrorOverlay(msg);
      hub.callbacks?.toast?.(msg, true);
      return false;
    }

    const data = await res.json().catch(() => ({}));
    const localCleared = res.headers?.get?.('X-Summon-Lite-Local-Cleared') === '1';

    if (localCleared) {
      closeLogoutErrorOverlay();
      teardown();
      window.SummonLiteScope?.beginReloadTransition?.({ userId: null, nodeId: null });
      return true;
    }

    const rawError = typeof data?.error === 'string' ? data.error.trim() : '';
    const msg = rawError
      ? (rawError.includes('本机退出未完成') ? rawError : `本机退出未完成：${rawError}`)
      : `本机退出未完成（HTTP ${res.status}）：未收到本机凭据清除确认，请重试。`;
    openLogoutErrorOverlay(msg);
    hub.callbacks?.toast?.(msg, true);
    return false;
  } finally {
    logoutBusy = false;
    if (!window.SummonLiteScope?.isFreezing?.()) {
      for (const b of document.querySelectorAll('[data-hub-action="logout"]')) b.disabled = false;
    }
  }
}

export async function updateProfile(displayName) {
  const res = await hubRequest('/hub/auth/profile', 'PUT', { displayName });
  if (res?.user) {
    hub.user = res.user;
    hub.callbacks?.onUserProfileUpdated?.(res.user);
  }
  return res?.user || null;
}

export async function uploadAvatar(dataUrl) {
  const res = await hubRequest('/hub/auth/avatar', 'PUT', { dataUrl });
  if (res?.user) {
    hub.user = res.user;
    hub.callbacks?.onUserProfileUpdated?.(res.user);
  }
  return res?.user || null;
}

export async function clearAvatar() {
  const res = await hubRequest('/hub/auth/avatar', 'DELETE');
  if (res?.user) {
    hub.user = res.user;
    hub.callbacks?.onUserProfileUpdated?.(res.user);
  }
  return res?.user || null;
}
