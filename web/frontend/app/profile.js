import { api, refreshOpenSettingsBody, render, toast } from './commands.js';
import { $, esc, icon } from './dom.js';
import { ownerIdentity, saveLocalProfile, userProfileErrorMessage } from './identity.js';
import { closeModal, showModal } from './modals.js';
import { state, ui } from './state.js';

function profileEditorHtml(identity) {
  return `<div class="modal-header"><div><h2>个人资料与头像</h2><p>${identity.signedIn ? '保存后将自动同步至云端账号与全部在线设备' : '保存至本机，用于对话展示与 Bot 称呼'}</p></div>
    <button type="button" class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close', 20)}</button></div>
    <form class="modal-form profile-editor-form" id="profile-editor-form">
      <div class="profile-avatar-editor">
        <div class="profile-crop-stage" id="profile-crop-stage" title="拖动调整头像位置">
          <canvas id="profile-crop-canvas" width="200" height="200"></canvas>
          <div class="profile-crop-ring" aria-hidden="true"></div>
        </div>
        <div class="profile-crop-controls">
          <label class="profile-zoom-row" id="profile-zoom-row" hidden>
            <span>缩放</span>
            <input type="range" id="profile-zoom-range" min="1" max="3" step="0.02" value="1">
          </label>
          <div class="profile-avatar-btns">
            <label class="secondary-button small-button settings-upload-btn">选择图片<input type="file" id="profile-avatar-file" accept="image/png,image/jpeg,image/webp" hidden></label>
            <button type="button" class="text-button" id="profile-avatar-clear" ${identity.hasServerAvatar ? '' : 'hidden'}>恢复默认</button>
          </div>
          <small class="subtle">支持 JPG / PNG / WebP，拖动裁切圆框并导出高清 512×512 头像</small>
        </div>
      </div>
      <label class="form-field"><span>显示名称</span><input name="displayName" type="text" maxlength="24" required value="${esc(identity.name === '用户' ? '' : identity.name)}" placeholder="输入你的名字（1–24 字）" autocomplete="off"></label>
      <div class="modal-footer"><button type="button" class="secondary-button" data-action="close-modal">取消</button><button type="submit" class="primary-button" id="profile-editor-save">保存资料</button></div>
    </form>`;
}

function clampOffsets(cropState, size) {
  if (!cropState.img) return;
  const baseScale = Math.max(size / cropState.img.width, size / cropState.img.height);
  const drawW = cropState.img.width * baseScale * cropState.zoom;
  const drawH = cropState.img.height * baseScale * cropState.zoom;
  const maxOx = Math.max(0, (drawW - size) / 2);
  const maxOy = Math.max(0, (drawH - size) / 2);
  cropState.ox = Math.max(-maxOx, Math.min(maxOx, cropState.ox));
  cropState.oy = Math.max(-maxOy, Math.min(maxOy, cropState.oy));
}

function createProfilePreview(cropState, ctx, form, identity) {
  return function drawPreview(targetCtx = ctx, size = 200) {
    if (!targetCtx) return;
    targetCtx.clearRect(0, 0, size, size);
    targetCtx.fillStyle = '#eceee8';
    targetCtx.fillRect(0, 0, size, size);
    if (cropState.img && !cropState.cleared) {
      clampOffsets(cropState, 200);
      const scaleFactor = size / 200;
      const baseScale = Math.max(size / cropState.img.width, size / cropState.img.height);
      const drawW = cropState.img.width * baseScale * cropState.zoom;
      const drawH = cropState.img.height * baseScale * cropState.zoom;
      const x = (size - drawW) / 2 + cropState.ox * scaleFactor;
      const y = (size - drawH) / 2 + cropState.oy * scaleFactor;
      targetCtx.imageSmoothingEnabled = true;
      targetCtx.imageSmoothingQuality = 'high';
      targetCtx.drawImage(cropState.img, x, y, drawW, drawH);
    } else {
      const ch = ([...(form?.elements?.displayName?.value?.trim() || identity.name || 'U')][0] || 'U').toUpperCase();
      targetCtx.fillStyle = '#dfe3d6';
      targetCtx.fillRect(0, 0, size, size);
      targetCtx.fillStyle = '#475443';
      targetCtx.font = `700 ${Math.round(size * 0.4)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      targetCtx.textAlign = 'center';
      targetCtx.textBaseline = 'middle';
      targetCtx.fillText(ch, size / 2, size / 2 + 2);
    }
  };
}

function bindAvatarInputs(cropState, drawPreview, { fileInput, zoomRange, zoomRow, clearBtn, form }) {
  const loadImageUrl = (src, isNewUpload = false) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      cropState.img = img;
      cropState.zoom = 1;
      cropState.ox = 0;
      cropState.oy = 0;
      cropState.cleared = false;
      if (isNewUpload) cropState.dirtyImage = true;
      if (zoomRange) zoomRange.value = '1';
      if (zoomRow) zoomRow.hidden = !isNewUpload;
      if (clearBtn) clearBtn.hidden = false;
      drawPreview();
    };
    img.onerror = () => {
      if (isNewUpload) toast('无法读取这张图片，请换一张重试', true);
      else drawPreview();
    };
    img.src = src;
  };

  if (cropState.src) loadImageUrl(cropState.src, false);
  else drawPreview();

  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => loadImageUrl(String(reader.result || ''), true);
    reader.onerror = () => toast('无法读取图片，请换一张重试', true);
    reader.readAsDataURL(file);
  });

  clearBtn?.addEventListener('click', () => {
    cropState.img = null;
    cropState.cleared = true;
    cropState.dirtyImage = false;
    if (zoomRow) zoomRow.hidden = true;
    clearBtn.hidden = true;
    drawPreview();
  });

  zoomRange?.addEventListener('input', () => {
    cropState.zoom = Number(zoomRange.value) || 1;
    cropState.dirtyImage = true;
    drawPreview();
  });

  form?.elements?.displayName?.addEventListener('input', () => {
    if (!cropState.img || cropState.cleared) drawPreview();
  });
}

function bindCropDrag(stage, cropState, drawPreview) {
  stage?.addEventListener('pointerdown', e => {
    if (!cropState.img || cropState.cleared || !cropState.dirtyImage) return;
    cropState.dragging = true;
    cropState.startX = e.clientX;
    cropState.startY = e.clientY;
    cropState.startOx = cropState.ox;
    cropState.startOy = cropState.oy;
    stage.setPointerCapture(e.pointerId);
  });
  stage?.addEventListener('pointermove', e => {
    if (!cropState.dragging) return;
    cropState.ox = cropState.startOx + (e.clientX - cropState.startX);
    cropState.oy = cropState.startOy + (e.clientY - cropState.startY);
    drawPreview();
  });
  const endDrag = () => { cropState.dragging = false; };
  stage?.addEventListener('pointerup', endDrag);
  stage?.addEventListener('pointercancel', endDrag);
}

function bindProfileSubmit({ modal, content, form, identity, cropState, drawPreview }) {
  form.onsubmit = async event => {
    event.preventDefault();
    if (ui.userProfileSaving) return;
    const displayName = String(form.elements.displayName?.value || '').trim();
    if (displayName.length < 1 || displayName.length > 24) {
      toast('名字需要 1–24 个字', true);
      return;
    }
    const saveBtn = $('#profile-editor-save', content);
    ui.userProfileSaving = true;
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '保存中…'; }
    try {
      const signedIn = Boolean(window.SummonHub?.state?.authenticated);
      if (displayName !== identity.name) {
        if (signedIn) await window.SummonHub.updateProfile(displayName);
        else state.userProfile = await api('/api/user-profile', 'PUT', { displayName });
      }
      if (cropState.cleared && identity.hasServerAvatar) {
        if (signedIn) await window.SummonHub.clearAvatar();
        else state.userProfile = await api('/api/user-profile/avatar', 'DELETE', {});
      } else if (cropState.dirtyImage && cropState.img) {
        const exportCanvas = document.createElement('canvas');
        exportCanvas.width = 512;
        exportCanvas.height = 512;
        const exportCtx = exportCanvas.getContext('2d');
        drawPreview(exportCtx, 512);
        const dataUrl = exportCanvas.toDataURL('image/jpeg', 0.92);
        if (signedIn) await window.SummonHub.uploadAvatar(dataUrl);
        else state.userProfile = await api('/api/user-profile/avatar', 'PUT', { dataUrl });
      }
      if (signedIn) {
        const fresh = await api('/api/user-profile').catch(() => null);
        if (fresh) state.userProfile = fresh;
      }
      saveLocalProfile({ localAccepted: true });
      ui.lastSidebarHtml = null;
      ui.lastMainHtml = null;
      await closeModal(modal);
      render();
      refreshOpenSettingsBody();
      toast(signedIn ? '资料已保存并同步到云端' : '资料已保存');
    } catch (error) {
      toast(userProfileErrorMessage(error, '保存资料失败，请稍后重试'), true);
    } finally {
      ui.userProfileSaving = false;
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = '保存资料'; }
    }
  };
}

export function openUserProfileModal() {
  const modal = $('#modal'), content = $('#modal-content');
  if (!modal || !content) return;
  const identity = ownerIdentity();
  const cropState = {
    img: null,
    src: identity.customAvatar || '',
    zoom: 1,
    ox: 0,
    oy: 0,
    dirtyImage: false,
    cleared: false,
    dragging: false,
    startX: 0,
    startY: 0,
    startOx: 0,
    startOy: 0,
  };
  modal.classList.remove('settings-modal', 'create-bot-modal');
  content.innerHTML = profileEditorHtml(identity);

  const canvas = $('#profile-crop-canvas', content);
  const ctx = canvas?.getContext('2d');
  const stage = $('#profile-crop-stage', content);
  const zoomRow = $('#profile-zoom-row', content);
  const zoomRange = $('#profile-zoom-range', content);
  const fileInput = $('#profile-avatar-file', content);
  const clearBtn = $('#profile-avatar-clear', content);
  const form = $('#profile-editor-form', content);
  const drawPreview = createProfilePreview(cropState, ctx, form, identity);
  bindAvatarInputs(cropState, drawPreview, { fileInput, zoomRange, zoomRow, clearBtn, form });
  bindCropDrag(stage, cropState, drawPreview);
  bindProfileSubmit({ modal, content, form, identity, cropState, drawPreview });
  showModal(modal);
}
