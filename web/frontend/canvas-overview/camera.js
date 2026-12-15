import { MIN_SCALE, cv } from './state.js';

function applyTransform(host) {
  const world = host?.querySelector('[data-cv-world]');
  const stage = host?.querySelector('[data-cv-stage]');
  if (world) {
    world.style.transform = `translate3d(${cv.x}px, ${cv.y}px, 0) scale(${cv.scale})`;
  }
  if (stage) {
    const gridStep = Math.max(14, 24 * cv.scale);
    stage.style.backgroundSize = `${gridStep}px ${gridStep}px`;
    stage.style.backgroundPosition = `${cv.x}px ${cv.y}px`;
  }
  const zoomLabel = host?.querySelector('[data-cv-zoom-label]');
  if (zoomLabel) zoomLabel.textContent = `${Math.round(cv.scale * 100)}%`;
}

function animateCamera(host, targetX, targetY, targetScale = cv.scale, duration = 340) {
  cancelAnimationFrame(cv.animFrame);
  const startX = cv.x, startY = cv.y, startScale = cv.scale;
  const t0 = performance.now();
  const tick = now => {
    const p = Math.min(1, (now - t0) / duration);
    const ease = 1 - Math.pow(1 - p, 3);
    cv.x = startX + (targetX - startX) * ease;
    cv.y = startY + (targetY - startY) * ease;
    cv.scale = startScale + (targetScale - startScale) * ease;
    applyTransform(host);
    if (p < 1) cv.animFrame = requestAnimationFrame(tick);
  };
  cv.animFrame = requestAnimationFrame(tick);
}

function fitView(host, animate = true) {
  const stage = host?.querySelector('[data-cv-stage]');
  if (!stage || !cv.layoutNodes.size) return;
  const rect = stage.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const node of cv.layoutNodes.values()) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.w);
    maxY = Math.max(maxY, node.y + node.h);
  }
  const padX = 72, padTop = 92, padBottom = 88;
  const availW = Math.max(240, rect.width - padX * 2 - (cv.inspector ? 360 : 0));
  const availH = Math.max(220, rect.height - padTop - padBottom);
  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);
  const nextScale = Math.min(1, Math.max(MIN_SCALE, Math.min(availW / contentW, availH / contentH)));
  const nextX = padX + (availW - contentW * nextScale) / 2 - minX * nextScale;
  const nextY = padTop + (availH - contentH * nextScale) / 2 - minY * nextScale;
  if (animate) animateCamera(host, nextX, nextY, nextScale);
  else { cv.x = nextX; cv.y = nextY; cv.scale = nextScale; applyTransform(host); }
}

function focusSubtree(host, nodeId) {
  const stage = host?.querySelector('[data-cv-stage]');
  const root = cv.layoutNodes.get(nodeId);
  if (!stage || !root) return;
  const rect = stage.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  let minX = root.x, minY = root.y, maxX = root.x + root.w, maxY = root.y + root.h;
  const walk = n => {
    minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.w); maxY = Math.max(maxY, n.y + n.h);
    if (n.expanded) for (const c of n.children) walk(c);
  };
  walk(root);

  const viewW = rect.width - (cv.inspector ? 360 : 0);
  const viewH = rect.height;
  const padL = 56, padR = 64, padT = 84, padB = 80;
  const leftScreen = minX * cv.scale + cv.x;
  const rightScreen = maxX * cv.scale + cv.x;
  const topScreen = minY * cv.scale + cv.y;
  const bottomScreen = maxY * cv.scale + cv.y;

  let nextX = cv.x, nextY = cv.y;
  if (rightScreen > viewW - padR) {
    nextX -= (rightScreen - (viewW - padR));
    if (minX * cv.scale + nextX < padL) nextX = padL - minX * cv.scale;
  } else if (leftScreen < padL) {
    nextX += (padL - leftScreen);
  }
  const centerY = (minY + maxY) / 2;
  if (topScreen < padT || bottomScreen > viewH - padB) {
    nextY = viewH / 2 - centerY * cv.scale;
  }
  if (Math.abs(nextX - cv.x) > 4 || Math.abs(nextY - cv.y) > 4) {
    animateCamera(host, nextX, nextY, cv.scale, 340);
  }
}

export { animateCamera, applyTransform, fitView, focusSubtree };
