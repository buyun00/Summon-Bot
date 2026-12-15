import { saveProactiveSettingsPatch } from './attention.js';
import { api, refreshOpenSettingsBody, render, scheduleRender, toast } from './commands.js';
import { $ } from './dom.js';
import { saveLocalProfile, userProfileErrorMessage } from './identity.js';
import { closeModal } from './modals.js';
import { navigate } from './navigation.js';
import { loadRoomMemory } from './room-data.js';
import { submitRoomMessage } from './send-message.js';
import { loadSettingsTabData } from './settings.js';
import { roomPath, state, tabs, ui } from './state.js';

function saveLocalName(form) {
  if (ui.userProfileSaving) return;
  const displayName = String(form.elements.name?.value || '').trim();
  if (displayName.length < 1 || displayName.length > 24) {
    toast('名字需要 1–24 个字', true);
    return;
  }
  if (!ui.protocolReady) {
    toast('服务尚未连接，请稍后再试', true);
    return;
  }
  ui.userProfileSaving = true;
  const btn = form.querySelector('button[type="submit"]');
  if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
  void api('/api/user-profile', 'PUT', { displayName })
    .then(saved => {
      state.userProfile = saved;
      saveLocalProfile({ localAccepted: true });
      ui.lastSidebarHtml = null;
      ui.lastMainHtml = null;
      render();
      toast('名字已保存');
    })
    .catch(error => toast(userProfileErrorMessage(error, '保存名字失败，请稍后重试'), true))
    .finally(() => {
      ui.userProfileSaving = false;
      if (document.activeElement && form.contains(document.activeElement)) document.activeElement.blur();
      refreshOpenSettingsBody();
    });
}

function saveHostProfile(form) {
  if (ui.hostProfileSaving || !ui.protocolReady || !state.hostProfile?.loaded) return;
  const content = String(form.elements.content?.value || '');
  ui.hostProfileSaving = true;
  const btn = form.querySelector('button[type="submit"]');
  if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
  const payload = { content, ...(typeof state.hostProfile?.mtime_ms === 'number' ? { expected_mtime_ms: state.hostProfile.mtime_ms } : {}) };
  void api('/api/host-profile', 'PUT', payload)
    .then(saved => {
      state.hostProfile = { content: String(saved?.content || ''), updated_at: saved?.updated_at || null, mtime_ms: Number(saved?.mtime_ms) || 0, loaded: true };
      toast(state.hostProfile.content ? '我的画像已保存' : '我的画像已清空');
    })
    .catch(error => {
      toast(error.message || '保存失败', true);
      if (error?.status === 409) void loadSettingsTabData('general');
    })
    .finally(() => {
      ui.hostProfileSaving = false;
      if (document.activeElement && form.contains(document.activeElement)) document.activeElement.blur();
      refreshOpenSettingsBody();
    });
}

function saveRoomMemory(form) {
  const targetRoomId = form.dataset.roomId || ui.roomId;
  const loadedMem = ui.roomMemory?.roomId === targetRoomId && ui.roomMemory.loaded ? ui.roomMemory : null;
  if (!targetRoomId || !loadedMem || ui.roomMemorySaving || !ui.protocolReady) return;
  const content = String(form.elements.content?.value || '');
  ui.roomMemorySaving = true;
  const btn = form.querySelector('button[type="submit"]');
  if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
  const payload = { content, ...(typeof loadedMem.mtime_ms === 'number' ? { expected_mtime_ms: loadedMem.mtime_ms } : {}) };
  void api(roomPath(targetRoomId) + '/memory', 'PUT', payload)
    .then(saved => {
      ui.roomMemory = {
        roomId: targetRoomId,
        content: String(saved?.content || ''),
        updated_at: saved?.updated_at || null,
        mtime_ms: Number(saved?.mtime_ms) || 0,
        entry_count: Number(saved?.entry_count) || 0,
        loaded: true,
      };
      ui.roomMemoryDraft = null;
      toast(ui.roomMemory.content ? '项目活规矩已保存' : '项目活规矩已清空');
    })
    .catch(error => {
      toast(error.message || '保存项目活规矩失败', true);
      if (error?.status === 409) {
        ui.roomMemoryDraft = null;
        void loadRoomMemory(targetRoomId, { silent: true });
      }
    })
    .finally(() => {
      ui.roomMemorySaving = false;
      if (document.activeElement && form.contains(document.activeElement)) document.activeElement.blur();
      scheduleRender();
    });
}

function onFormsSubmit(event) {
  const form = event.target;
  if (form.id === 'local-profile-form') {
    event.preventDefault();
    return saveLocalName(form);
  }
  if (form.id === 'host-profile-form') {
    event.preventDefault();
    return saveHostProfile(form);
  }
  if (form.id === 'room-memory-form') {
    event.preventDefault();
    return saveRoomMemory(form);
  }
  if (form.id !== 'message-form') return;
  event.preventDefault();
  void submitRoomMessage(form).catch(error => toast(error.message,true));
}

function onFormsChange(event) {
  const el = event.target?.closest?.('[data-field-setting]');
  if (!el) return;
  const key = el.dataset.fieldSetting;
  const current = state.fieldOverview?.proactive_settings || state.proactiveSettings || {
    implicit_proactive_enabled: true,
    quiet_hours: { enabled: true, start: '23:00', end: '08:00' },
  };
  const quiet = { ...(current.quiet_hours || { enabled: true, start: '23:00', end: '08:00' }) };
  if (key === 'implicit_proactive_enabled') {
    void saveProactiveSettingsPatch({ implicit_proactive_enabled: Boolean(el.checked) });
  } else if (key === 'quiet_enabled') {
    void saveProactiveSettingsPatch({ quiet_hours: { ...quiet, enabled: Boolean(el.checked) } });
  } else if (key === 'quiet_start' && el.value) {
    void saveProactiveSettingsPatch({ quiet_hours: { ...quiet, start: el.value } });
  } else if (key === 'quiet_end' && el.value) {
    void saveProactiveSettingsPatch({ quiet_hours: { ...quiet, end: el.value } });
  }
}

function onFormsToggle(event) {
  if (event.target.matches?.('.avatar-custom')) ui.avatarCustomOpen = event.target.open;
  if (event.target.matches?.('[data-room-memory-details]')) {
    ui.roomMemoryOpen = event.target.open;
    if (event.target.open && ui.roomId && ui.roomMemory?.roomId !== ui.roomId) {
      void loadRoomMemory(ui.roomId, { silent: true });
    }
  }
}

export function installForms() {
  document.addEventListener('submit', onFormsSubmit);
  document.addEventListener('change', onFormsChange);
  $('#modal').addEventListener('click', event => { if (event.target === $('#modal')) { const box = $('#modal').getBoundingClientRect(); if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) closeModal(); } });
  $('#modal').addEventListener('cancel', event => { event.preventDefault(); closeModal(); });
  window.addEventListener('hashchange', () => { const view = location.hash.slice(1); if (tabs.some(tab => tab.id === view) && ui.view !== view) navigate(view); });
  document.addEventListener('toggle', onFormsToggle, true);
  document.addEventListener('input', event => {
    const form = event.target?.closest?.('#room-memory-form');
    if (form && event.target.name === 'content') {
      ui.roomMemoryDraft = { roomId: form.dataset.roomId || ui.roomId, content: event.target.value };
    }
  });
}
