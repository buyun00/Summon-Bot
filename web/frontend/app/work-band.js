import { render } from './commands.js';
import { $, $$, esc } from './dom.js';
import { composerKey, roomById, roomPresentation, ui } from './state.js';
import {
  WORK_QUIET_THRESHOLD_MS, currentRoomTasks, currentRoomWorkState, formatElapsedClock,
  formatQuietDuration, selectedRoomTask,
} from './work-state.js';

export function renderUnifiedWorkBand(room, items, work, drawerOpen) {
  const isCompanion = roomPresentation(room) === 'companion';
  const ws = isCompanion ? null : currentRoomWorkState(room);
  const summary = ws?.summary || null;

  if (summary?.visible) {
    const tone = summary.tone === 'warn' ? 'warn' : 'ok';
    const isLive = Boolean(summary.live);
    const startedMs = summary.started_at || 0;
    const elapsed = isLive && startedMs > 0 ? formatElapsedClock(Date.now() - startedMs) : '';
    const railDeterminate = summary.rail_pct != null;
    const railPct = railDeterminate ? Math.max(4, Math.min(100, summary.rail_pct)) : 0;

    return `<div class="composer-work-band ${drawerOpen ? 'drawer-open' : ''}">
      <button type="button" class="cwb-main" data-action="toggle-room-executions" aria-expanded="${drawerOpen}">
        <div class="cwb-row">
          <span class="work-dot is-${esc(tone)} ${isLive ? 'is-live' : ''}"></span>
          <span class="cwb-name">${esc(summary.title)}</span>
          ${summary.progress ? `<span class="cwb-batch">${esc(summary.progress)}</span>` : ''}
          ${summary.detail ? `<span class="cwb-sep">·</span><span class="${tone === 'warn' ? 'cwb-waiting' : (isLive ? 'shimmer-status cwb-step' : 'cwb-step')}">${esc(summary.detail)}</span>` : ''}
          ${elapsed ? `<span class="cwb-timer" data-live-timer data-started-at="${startedMs}">${esc(elapsed)}</span>` : ''}
          <span class="cwb-chevron" aria-hidden="true">${drawerOpen ? '▴' : '▾'}</span>
        </div>
      </button>
      <div class="cwb-rail ${railDeterminate ? 'is-determinate' : ''}" aria-hidden="true">
        <span class="cwb-rail-fill" ${railDeterminate ? `style="width:${railPct}%"` : ''}></span>
      </div>
    </div>`;
  }

  if (!work || !items.length) return '';
  const { primary } = work;
  const isWarn = Boolean(work.hasWaitingInput || work.isQuiet);
  const detailText = work.isQuiet
    ? `等待响应（${formatQuietDuration(work.quietMs)}）`
    : primary.text;
  const elapsedLabel = !isWarn ? formatElapsedClock(work.elapsedMs) : '';

  return `<div class="composer-work-band ${drawerOpen ? 'drawer-open' : ''}">
    <button type="button" class="cwb-main" data-action="toggle-room-executions" aria-expanded="${drawerOpen}">
      <div class="cwb-row">
        <span class="work-dot is-${isWarn ? 'warn' : 'ok'} ${isWarn ? '' : 'is-live'}"></span>
        <span class="cwb-name">${esc(work.actorLabel)}</span>
        <span class="cwb-sep">·</span>
        <span class="${isWarn ? 'cwb-waiting' : 'shimmer-status cwb-step'}">${esc(detailText)}</span>
        ${elapsedLabel ? `<span class="cwb-timer" data-live-timer data-started-at="${work.startedAt}">${esc(elapsedLabel)}</span>` : ''}
        <span class="cwb-chevron" aria-hidden="true">${drawerOpen ? '▴' : '▾'}</span>
      </div>
    </button>
    <div class="cwb-rail ${work.progressPct != null ? 'is-determinate' : ''}" aria-hidden="true">
      <span class="cwb-rail-fill" ${work.progressPct != null ? `style="width:${work.progressPct}%"` : ''}></span>
    </div>
  </div>`;
}

let liveWorkClockTimer = null;
function stopLiveWorkClock() {
  if (liveWorkClockTimer) { clearInterval(liveWorkClockTimer); liveWorkClockTimer = null; }
}
export function tickLiveWorkTimers() {
  const nowMs = Date.now();
  for (const el of $$('[data-live-timer]')) {
    const startedAt = Number(el.dataset.startedAt || 0);
    if (startedAt > 0) el.textContent = formatElapsedClock(nowMs - startedAt);
  }
  for (const el of $$('[data-live-quiet-duration]')) {
    const updatedAt = Number(el.dataset.updatedAt || 0);
    if (updatedAt > 0) el.textContent = formatQuietDuration(nowMs - updatedAt);
  }
  if (ui.view !== 'chat' || !ui.roomId) return;
  const epoch = ui.roomWorkEpoch[ui.roomId];
  if (!epoch) {
    if (!$('[data-live-timer]')) stopLiveWorkClock();
    return;
  }
  const shouldBeQuiet = (nowMs - epoch.lastUpdateAt) >= WORK_QUIET_THRESHOLD_MS;
  if (!epoch.wasQuiet && shouldBeQuiet) {
    render();
  }
}
function ensureLiveWorkClock() {
  const hasTimers = Boolean($('[data-live-timer]'));
  if (!hasTimers) { stopLiveWorkClock(); return; }
  tickLiveWorkTimers();
  if (!liveWorkClockTimer) {
    liveWorkClockTimer = setInterval(() => {
      if (document.hidden) return;
      if (!$('[data-live-timer]')) { stopLiveWorkClock(); return; }
      tickLiveWorkTimers();
    }, 1000);
  }
}
export function syncBotActivityDock() {
  ensureLiveWorkClock();
}

let taskSwipeStart = null;

function onWorkBandTouchend(event) {
  if (!taskSwipeStart || !ui.roomId) return;
  const start = taskSwipeStart;
  taskSwipeStart = null;
  if (Date.now() - start.at > 800 || !event.changedTouches.length) return;
  const dx = event.changedTouches[0].clientX - start.x;
  const dy = event.changedTouches[0].clientY - start.y;
  if (Math.abs(dx) < 42 || Math.abs(dx) < Math.abs(dy) * 1.25) return;
  const tasks = currentRoomTasks(roomById(ui.roomId));
  if (tasks.length < 2) return;
  const cur = selectedRoomTask(roomById(ui.roomId));
  const curIdx = Math.max(0, tasks.findIndex(t => t.id === cur?.id));
  const nextIdx = dx < 0 ? (curIdx + 1) % tasks.length : (curIdx - 1 + tasks.length) % tasks.length;
  ui.selectedTaskIdByRoom[composerKey(ui.roomId)] = tasks[nextIdx].id;
  render();
}

export function installWorkBand() {
  document.addEventListener('touchstart', event => {
    const target = event.target?.closest?.('[data-task-swipe-band]');
    if (!target || event.touches.length !== 1) return;
    taskSwipeStart = { x: event.touches[0].clientX, y: event.touches[0].clientY, at: Date.now() };
  }, { passive: true });
  document.addEventListener('touchend', onWorkBandTouchend, { passive: true });
}
