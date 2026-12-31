import { withLanguageContextChange, refreshLanguageMarkup, t as tr, translatedHtml as th } from './app/i18n.js';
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
  const card = () => `<div class="hub-auth-card" role="dialog" aria-modal="true" aria-label="${isReg ? th('web.hub.create_a_summon_bot_account') : th('web.hub.lite_login')}">
      <div class="hub-auth-head">
        ${window.SummonLanguageUI.renderQuickLanguageSelect()}
        <div>
          <h1>Summon Bot Lite</h1>
          <p>${th('web.hub.sign_in_to_the_hub_to')}</p>
        </div>
        <button type="button" class="secondary-button small-button lite-update-entry" data-action="open-settings" data-tab="updates">${th('web.hub.check_for_updates')}</button>
      </div>
      <div class="hub-auth-tabs" role="tablist">
        <button type="button" role="tab" aria-selected="${!isReg}" class="${!isReg ? 'active' : ''}" data-hub-action="auth-tab" data-mode="login">${th('web.hub.account_sign_in')}</button>
        <button type="button" role="tab" aria-selected="${isReg}" class="${isReg ? 'active' : ''}" data-hub-action="auth-tab" data-mode="register">${th('web.hub.register_with_an_invite')}</button>
      </div>
      <form class="hub-auth-form" id="hub-auth-form">
        <label class="hub-field"><span>${th('web.hub.region')}</span><select name="region">
          <option value="auto">${th('web.hub.region_auto')}</option>
          <option value="cn">${th('web.hub.region_cn')}</option>
          <option value="global">${th('web.hub.region_global')}</option>
        </select></label>
        ${isReg ? `<label class="hub-field"><span>${th('web.hub.invite_code')}</span><input name="inviteCode" required autocomplete="off" placeholder="${th('web.hub.e_g_summon_xxxx_xxxx_xxxx')}"></label>` : ''}
        <label class="hub-field"><span>${th('web.hub.username')}</span><input name="username" required autocomplete="username" placeholder="${th('web.hub.2_32_letters_or_digits')}"></label>
        ${isReg ? `<label class="hub-field"><span>${th('web.hub.display_name_optional')}</span><input name="displayName" autocomplete="name" placeholder="${th('web.hub.your_nickname')}"></label>` : ''}
        <label class="hub-field"><span>${th('web.hub.password')}</span><input name="password" type="password" required autocomplete="${isReg ? 'new-password' : 'current-password'}" placeholder="${isReg ? th('web.hub.at_least_8_characters') : th('web.hub.enter_password')}"></label>
        <p class="hub-auth-error" id="hub-auth-error" role="alert" ${initialError ? '' : 'hidden'}>${escapeHubText(initialError)}</p>
        <button type="submit" class="primary-button hub-auth-submit">${isReg ? th('web.hub.register_and_connect') : th('protect.auth.secret.open_login')}</button>
      </form>
    </div>`;

  root.innerHTML = card();

  const showSignInError = error => {
    const errEl = root.querySelector('#hub-auth-error');
    const raw = error.detail ?? error.message;
    errEl.textContent = [tr('web.hub.sign_in_failed_check_your_account'), raw].filter(Boolean).join(' · ');
  };
  let signInError;
  root.refreshLanguage = () => {
    refreshLanguageMarkup(root, card());
    if (signInError) showSignInError(signInError);
  };

  const form = root.querySelector('#hub-auth-form');
  form.onsubmit = async event => {
    event.preventDefault();
    const errEl = root.querySelector('#hub-auth-error');
    const submitBtn = root.querySelector('.hub-auth-submit');
    signInError = null;
    errEl.hidden = true;
    submitBtn.disabled = true;
    const fd = new FormData(form);
    const payload = Object.fromEntries(fd.entries());
    try {
      const endpoint = isReg ? '/hub/auth/register' : '/hub/auth/login';
      await withLanguageContextChange(async () => {
        const res = await hubRequest(endpoint, 'POST', payload, { authEndpoint: true });
        await applyAuthResult(res);
      });
    } catch (error) {
      signInError = error;
      showSignInError(error);
      errEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  };
}

export async function applyAuthResult(res) {
  const user = res?.user;
  if (!user?.id) {
    throw new Error(tr('web.hub.the_hub_returned_an_invalid_session'));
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
  const detail = String(detailMessage || tr('web.hub.couldnt_delete_local_credentials_check_access')).trim();
  root.innerHTML = `<div class="hub-auth-card" role="alertdialog" aria-modal="true" aria-label="${th('web.hub.local_sign_out_incomplete')}">
      <div class="hub-auth-head">
        <div>
          <h1>${th('web.hub.local_sign_out_incomplete')}</h1>
          <p>${escapeHubText(detail)}</p>
        </div>
      </div>
      <div class="lite-preview-actions" style="justify-content:flex-end;margin-top:18px">
        <button type="button" class="secondary-button" data-hub-action="dismiss-logout-error">${th('web.hub.stay_signed_in')}</button>
        <button type="button" class="primary-button" data-hub-action="logout">${th('web.hub.retry_sign_out')}</button>
      </div>
    </div>`;
}

export async function logoutAccount() {
  if (logoutBusy || window.SummonLiteScope?.isFreezing?.()) return false;
  return withLanguageContextChange(performLogout);
}

async function performLogout() {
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
      const msg = err?.message ? tr('web.hub.logout_detail', { value: err.message }) : tr('web.hub.sign_out_incomplete_couldnt_confirm_credential');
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
      ? tr('web.hub.logout_detail', { value: rawError })
      : tr('web.hub.logout_http', { value: res.status });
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
