import { $, esc, icon } from './dom.js';

export function attachmentSize(bytes) { return bytes < 1024 * 1024 ? `${Math.max(1, Math.ceil(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`; }
const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif)(?:[?#]|$)/i;
function isImageFileName(name) { return typeof name === 'string' && IMAGE_FILE_EXT_RE.test(name.trim()); }
function isImageAttachment(item) {
  if (!item || item.unavailable) return false;
  if (typeof item.previewUrl === 'string' && item.previewUrl) return true;
  if (typeof item.mimeType === 'string' && item.mimeType.startsWith('image/')) return true;
  return isImageFileName(item.name);
}
function withQueryParam(url, key, val) {
  if (!url) return '';
  if (new RegExp(`[?&]${key}=`).test(url)) return url;
  return url + (url.includes('?') ? '&' : '?') + `${key}=${val}`;
}
export function attachmentUrl(item, preview = false) {
  let path = preview ? item?.previewUrl : item?.url;
  if (preview && !path && isImageAttachment(item) && typeof item?.url === 'string') {
    if (/^\/api\/attachments\/[a-z0-9-]+$/i.test(item.url)) path = `${item.url}/preview`;
    else if (/^\/api\/files\/[^/?#]+\/download(?:\?revision=\d+)?$/i.test(item.url)) path = withQueryParam(item.url, 'preview', '1');
  }
  if (typeof path === 'string' && /^\/api\/(?:attachments\/[a-z0-9-]+(?:\/preview)?|files\/[^/?#]+\/download(?:\?(?:revision=\d+&?|preview=1&?|thumb=1&?)+)?|workspaces\/[^/?#]+\/file\?[^\s]+)$/i.test(path)) {
    return window.SummonHub?.apiPath?.(path) || path;
  }
  return '';
}
export function collectMessageMedia(message) {
  const images = [];
  const fileAttachments = [];
  const nonImageRefs = [];
  for (const item of (message?.attachments || [])) {
    if (isImageAttachment(item)) {
      const url = attachmentUrl(item, false);
      const fullSrc = attachmentUrl(item, true) || url;
      if (fullSrc) {
        const thumbSrc = withQueryParam(fullSrc, 'thumb', '1');
        images.push({ thumbSrc, fullSrc, downloadUrl: url || fullSrc, name: item.name || item.id });
        continue;
      }
    }
    fileAttachments.push(item);
  }
  for (const ref of (message?.references || [])) {
    if (ref?.kind === 'workspace_file' && ref.workspace_id && ref.path && isImageFileName(ref.path)) {
      const basePath = `/api/workspaces/${encodeURIComponent(ref.workspace_id)}/file?path=${encodeURIComponent(ref.path)}`;
      const apiBase = window.SummonHub?.apiPath?.(basePath) || basePath;
      const fullSrc = withQueryParam(apiBase, 'preview', '1');
      const thumbSrc = withQueryParam(fullSrc, 'thumb', '1');
      const name = String(ref.path).split('/').pop() || ref.path;
      images.push({ thumbSrc, fullSrc, downloadUrl: apiBase, name });
    } else {
      nonImageRefs.push(ref);
    }
  }
  return { images, fileAttachments, nonImageRefs };
}
export function renderMessageImageGallery(images) {
  if (!images.length) return '';
  const galleryPayload = esc(JSON.stringify(images.map(img => ({ src: img.fullSrc, download: img.downloadUrl, name: img.name }))));
  if (images.length === 1) {
    const img = images[0];
    return `<div class="msg-media-single"><button type="button" class="msg-media-btn" data-action="preview-image" data-gallery="${galleryPayload}" data-index="0" data-src="${esc(img.fullSrc)}" data-download="${esc(img.downloadUrl)}" data-name="${esc(img.name)}" aria-label="查看图片 ${esc(img.name)}"><img src="${esc(img.thumbSrc)}" alt="${esc(img.name)}" loading="lazy" decoding="async"></button></div>`;
  }
  const slides = images.map((img, i) => {
    const eager = i <= 1;
    const imgTag = eager
      ? `<img src="${esc(img.thumbSrc)}" alt="${esc(img.name)}" loading="lazy" decoding="async">`
      : `<img data-lazy-src="${esc(img.thumbSrc)}" alt="${esc(img.name)}" loading="lazy" decoding="async">`;
    return `<div class="msg-media-slide" data-slide-index="${i}"><button type="button" class="msg-media-btn" data-action="preview-image" data-gallery="${galleryPayload}" data-index="${i}" data-src="${esc(img.fullSrc)}" data-download="${esc(img.downloadUrl)}" data-name="${esc(img.name)}" aria-label="查看第 ${i + 1} 张图片 ${esc(img.name)}">${imgTag}</button></div>`;
  }).join('');
  const dots = images.length <= 8
    ? `<div class="msg-media-dots" aria-hidden="true">${images.map((_, i) => `<span class="msg-media-dot${i === 0 ? ' is-active' : ''}"></span>`).join('')}</div>`
    : '';
  return `<div class="msg-media-carousel" data-media-carousel data-total="${images.length}" data-index="0">
    <div class="msg-media-track" data-carousel-track>${slides}</div>
    <span class="msg-media-counter" data-carousel-counter>1 / ${images.length}</span>
    <button type="button" class="msg-media-nav is-prev" data-action="carousel-prev" aria-label="上一张" disabled>${icon('chevronBack', 16)}</button>
    <button type="button" class="msg-media-nav is-next" data-action="carousel-next" aria-label="下一张">${icon('chevronRight', 16)}</button>
    ${dots}
  </div>`;
}
export function syncCarouselState(carousel, targetIndex = null) {
  if (!carousel) return;
  const track = carousel.querySelector('[data-carousel-track]');
  if (!track) return;
  const total = Number(carousel.dataset.total) || 1;
  const width = track.clientWidth || 1;
  const idx = targetIndex != null
    ? Math.max(0, Math.min(total - 1, targetIndex))
    : Math.max(0, Math.min(total - 1, Math.round(track.scrollLeft / width)));
  if (targetIndex != null) {
    track.scrollTo({ left: idx * width, behavior: 'smooth' });
  }
  carousel.dataset.index = String(idx);
  const counter = carousel.querySelector('[data-carousel-counter]');
  if (counter) counter.textContent = `${idx + 1} / ${total}`;
  const prevBtn = carousel.querySelector('.msg-media-nav.is-prev');
  const nextBtn = carousel.querySelector('.msg-media-nav.is-next');
  if (prevBtn) prevBtn.disabled = idx <= 0;
  if (nextBtn) nextBtn.disabled = idx >= total - 1;
  const dots = carousel.querySelectorAll('.msg-media-dot');
  dots.forEach((dot, i) => dot.classList.toggle('is-active', i === idx));
  // Hydrate nearby slides (idx - 1 .. idx + 1) lazily to keep list scrolling butter-smooth.
  for (let i = Math.max(0, idx - 1); i <= Math.min(total - 1, idx + 1); i++) {
    const img = track.querySelector(`.msg-media-slide[data-slide-index="${i}"] img[data-lazy-src]`);
    if (img) {
      img.src = img.dataset.lazySrc;
      img.removeAttribute('data-lazy-src');
    }
  }
}
const lightboxState = { items: [], index: 0 };
function renderImageLightbox() {
  const lb = $('#lightbox');
  if (!lb || !lightboxState.items.length) return;
  const total = lightboxState.items.length;
  const idx = Math.max(0, Math.min(total - 1, lightboxState.index));
  lightboxState.index = idx;
  const item = lightboxState.items[idx];
  const counter = total > 1 ? `<span class="lightbox-counter">${idx + 1} / ${total}</span>` : '';
  const nav = total > 1
    ? `<button type="button" class="lightbox-nav is-prev" data-action="lightbox-prev" aria-label="上一张" ${idx <= 0 ? 'disabled' : ''}>${icon('chevronBack', 20)}</button>
       <button type="button" class="lightbox-nav is-next" data-action="lightbox-next" aria-label="下一张" ${idx >= total - 1 ? 'disabled' : ''}>${icon('chevronRight', 20)}</button>`
    : '';
  lb.innerHTML = `<div class="lightbox-card">
    <div class="lightbox-header">
      <div class="lightbox-title"><strong>${esc(item.name || '图片预览')}</strong>${counter}</div>
      <div class="lightbox-actions">
        <a class="secondary-button" href="${esc(item.download || item.src)}" download="${esc(item.name || '')}">下载原图</a>
        <button type="button" class="icon-button" data-action="close-lightbox" aria-label="关闭">${icon('close', 18)}</button>
      </div>
    </div>
    <div class="lightbox-stage">${nav}<img src="${esc(item.src)}" alt="${esc(item.name || '')}" decoding="async"></div>
  </div>`;
  lb.hidden = false;
}
export function openImageLightbox(items, index = 0) {
  lightboxState.items = items;
  lightboxState.index = index;
  renderImageLightbox();
}
export function stepImageLightbox(delta) {
  if (!lightboxState.items.length) return;
  const next = Math.max(0, Math.min(lightboxState.items.length - 1, lightboxState.index + delta));
  if (next === lightboxState.index) return;
  lightboxState.index = next;
  renderImageLightbox();
}
export function closeImageLightbox() {
  lightboxState.items = [];
  lightboxState.index = 0;
  const lb = $('#lightbox');
  if (lb) { lb.hidden = true; lb.innerHTML = ''; }
}
const carouselScrollFrames = new WeakMap();

export function renderMessageAttachments(items = []) {
  if (!items.length) return '';
  const cards = items.map(item => {
    const url = attachmentUrl(item), name = item.name || item.id;
    const title = '<span><strong>' + esc(name) + '</strong><small>' + (item.size == null ? '' : attachmentSize(item.size)) + '</small></span>';
    if (item.unavailable) return '<span class="message-attachment">' + icon('file', 24) + '<span>' + esc(name) + ' · 文件不可用</span></span>';
    if (!url) return '<button type="button" class="message-attachment" data-action="open-file" data-id="' + esc(item.id) + '">' + icon('file', 24) + title + '</button>';
    const rawView = typeof item.openUrl === 'string' && /^\/api\/attachments\/[a-z0-9-]+\/view$/i.test(item.openUrl) ? item.openUrl : '';
    const view = rawView ? (window.SummonHub?.apiPath?.(rawView) || rawView) : '';
    const fileIdMatch = typeof item.url === 'string' ? item.url.match(/^\/api\/files\/([^/?#]+)\/download/i) : null;
    const fileId = fileIdMatch ? decodeURIComponent(fileIdMatch[1]) : '';
    return '<div class="message-attachment-row">' +
      '<button type="button" class="message-attachment message-attachment-open" data-action="open-attachment"' +
        ' data-url="' + esc(url) + '"' +
        (view ? ' data-view="' + esc(view) + '"' : '') +
        (fileId ? ' data-file-id="' + esc(fileId) + '"' : '') +
        ' data-name="' + esc(name) + '"' +
        ' title="使用默认程序打开">' +
        icon('file', 24) + title +
      '</button>' +
      '<a class="message-attachment-download" href="' + esc(url) + '" download="' + esc(name) + '" title="下载文件" aria-label="下载 ' + esc(name) + '">' +
        icon('install', 16) +
      '</a>' +
    '</div>';
  });
  return '<div class="message-attachments">' + cards.join('') + '</div>';
}

function onMediaScroll(event) {
  const track = event.target;
  if (!track || typeof track.matches !== 'function' || !track.matches('[data-carousel-track]')) return;
  if (carouselScrollFrames.has(track)) return;
  const frameId = requestAnimationFrame(() => {
    carouselScrollFrames.delete(track);
    const carousel = track.closest('[data-media-carousel]');
    if (carousel) syncCarouselState(carousel);
  });
  carouselScrollFrames.set(track, frameId);
}

export function installMedia() {
  document.addEventListener('scroll', onMediaScroll, true);
  document.addEventListener('keydown', event => {
    const lb = $('#lightbox');
    if (!lb || lb.hidden) return;
    if (event.key === 'Escape') { event.preventDefault(); closeImageLightbox(); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); stepImageLightbox(-1); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); stepImageLightbox(1); }
  });
}
