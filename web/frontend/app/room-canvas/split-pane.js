import { unreadRoomBadge } from '../conversation-list.js';
import { $, icon } from '../dom.js';
import { collectRoomPendingActions } from '../execution-prompts.js';
import { activeNodeId } from '../state.js';

const SPLIT_WIDTH_KEY = 'summon:canvas-chat-width:v1';
const CHAT_COLLAPSED_PREFIX = 'summon:canvas-chat-collapsed:v1:';
const DEFAULT_SPLIT_CHAT_WIDTH = 390;
const MIN_SPLIT_CHAT_WIDTH = 300;
const MAX_SPLIT_CHAT_WIDTH = 640;

const chatCollapsedByRoom = new Map(); // cacheKey -> boolean
let autoCollapsedSidebarForCanvas = false;

function splitCacheKey(roomId, nodeId = activeNodeId()) {
  return `${nodeId || 'local'}::${roomId || ''}`;
}

export function readSplitChatWidth() {
  try {
    const raw = Number(localStorage.getItem(SPLIT_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= MIN_SPLIT_CHAT_WIDTH && raw <= MAX_SPLIT_CHAT_WIDTH) return Math.round(raw);
  } catch {}
  return DEFAULT_SPLIT_CHAT_WIDTH;
}

function writeSplitChatWidth(width) {
  try { localStorage.setItem(SPLIT_WIDTH_KEY, String(Math.round(width))); } catch {}
}

export function isCanvasChatCollapsed(roomId, nodeId = activeNodeId()) {
  const key = splitCacheKey(roomId, nodeId);
  if (chatCollapsedByRoom.has(key)) return chatCollapsedByRoom.get(key);
  try {
    const saved = localStorage.getItem(`${CHAT_COLLAPSED_PREFIX}${key}`);
    if (saved === '1' || saved === '0') {
      const val = saved === '1';
      chatCollapsedByRoom.set(key, val);
      return val;
    }
  } catch {}
  return typeof window !== 'undefined' && window.innerWidth < 900;
}

export function setCanvasChatCollapsed(roomId, collapsed, nodeId = activeNodeId()) {
  const key = splitCacheKey(roomId, nodeId);
  const next = Boolean(collapsed);
  chatCollapsedByRoom.set(key, next);
  try { localStorage.setItem(`${CHAT_COLLAPSED_PREFIX}${key}`, next ? '1' : '0'); } catch {}
}

export function syncAutoCollapseLeftSidebar(shouldPreferCompactSidebar) {
  const shell = $('.app-shell');
  if (!shell) return;
  if (shouldPreferCompactSidebar && typeof window !== 'undefined' && window.innerWidth < 1360) {
    if (!shell.classList.contains('sidebar-collapsed')) {
      shell.classList.add('sidebar-collapsed');
      autoCollapsedSidebarForCanvas = true;
    }
  } else if (!shouldPreferCompactSidebar && autoCollapsedSidebarForCanvas) {
    shell.classList.remove('sidebar-collapsed');
    autoCollapsedSidebarForCanvas = false;
  }
}

export function renderCanvasChatFab(room) {
  const unreadHtml = unreadRoomBadge(room);
  const pendingCount = collectRoomPendingActions(room).length;
  const badgeHtml = unreadHtml || (pendingCount
    ? `<span class="canvas-fab-pending-dot" title="有 ${pendingCount} 项待决定" aria-label="有待决定"></span>`
    : '');
  return `<div class="canvas-chat-fab" role="region" aria-label="画布对话快捷栏">
    <button type="button" class="canvas-chat-fab-main" data-action="canvas-chat-expand" title="展开右侧群聊与指令栏">
      ${icon('chat', 15)}<span>展开对话</span>${badgeHtml}
    </button>
    <span class="canvas-chat-fab-sep" aria-hidden="true"></span>
    <button type="button" class="canvas-chat-fab-edit" data-action="canvas-design-start" title="让 AI 改页面">
      ${icon('edit', 14)}<span>改页面</span>
    </button>
  </div>`;
}

export function installCanvasSplitResizer(refs) {
  const resizer = refs?.canvasResizer;
  const split = refs?.split;
  const conversation = refs?.conversation;
  if (!resizer || !split || resizer._bound) return;
  resizer._bound = true;

  let dragging = false;
  let startX = 0;
  let startWidth = DEFAULT_SPLIT_CHAT_WIDTH;
  let currentWidth = DEFAULT_SPLIT_CHAT_WIDTH;

  const applyWidth = width => {
    const splitRect = split.getBoundingClientRect();
    const maxByContainer = Math.max(MIN_SPLIT_CHAT_WIDTH, Math.floor(splitRect.width - 360));
    const clamped = Math.max(MIN_SPLIT_CHAT_WIDTH, Math.min(Math.min(MAX_SPLIT_CHAT_WIDTH, maxByContainer), Math.round(width)));
    currentWidth = clamped;
    split.style.setProperty('--canvas-chat-width', `${clamped}px`);
  };

  resizer.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    startX = event.clientX;
    startWidth = refs.chatPane?.getBoundingClientRect().width || readSplitChatWidth();
    currentWidth = startWidth;
    conversation?.classList.add('is-resizing-canvas-split');
    try { resizer.setPointerCapture(event.pointerId); } catch {}
  });

  resizer.addEventListener('pointermove', event => {
    if (!dragging) return;
    applyWidth(startWidth + (startX - event.clientX));
  });

  const endDrag = event => {
    if (!dragging) return;
    dragging = false;
    conversation?.classList.remove('is-resizing-canvas-split');
    try { resizer.releasePointerCapture(event.pointerId); } catch {}
    writeSplitChatWidth(currentWidth);
  };

  resizer.addEventListener('pointerup', endDrag);
  resizer.addEventListener('pointercancel', endDrag);
  resizer.addEventListener('dblclick', () => {
    applyWidth(DEFAULT_SPLIT_CHAT_WIDTH);
    writeSplitChatWidth(DEFAULT_SPLIT_CHAT_WIDTH);
  });
}
