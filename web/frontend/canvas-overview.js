import { animateCamera, applyTransform, fitView, focusSubtree } from './canvas-overview/camera.js';
import { renderInspector } from './canvas-overview/inspector.js';
import { bezierPath, computeLayout } from './canvas-overview/layout.js';
import { renderNodeInner } from './canvas-overview/nodes.js';
import { MAX_SCALE, MIN_SCALE, botCacheKey, ctx, cv, setContext } from './canvas-overview/state.js';
import { buildTree } from './canvas-overview/tree.js';

function ensureBotDetail(botId, host, revision = null) {
  if (!botId || !ctx?.api) return;
  const key = botCacheKey(botId);
  const cached = cv.botDetailsCache.get(key);
  if (cached && (revision == null || cached.revision === revision)) return;
  if (cv.botDetailsLoading.has(key)) return;
  cv.botDetailsLoading.add(key);
  void ctx.api(`/api/bots/${encodeURIComponent(botId)}`).then(detail => {
    if (detail?.id) cv.botDetailsCache.set(key, { detail, revision: detail.revision ?? revision });
    if (host?.isConnected) patchCanvasDom(host);
  }).catch(() => {}).finally(() => {
    cv.botDetailsLoading.delete(key);
  });
}

function patchCanvasDom(host) {
  if (!host || !ctx) return;
  const roots = buildTree();
  const { nodes, edges } = computeLayout(roots);
  cv.layoutNodes = nodes;
  cv.layoutEdges = edges;

  const nodesLayer = host.querySelector('[data-cv-nodes]');
  const edgesLayer = host.querySelector('[data-cv-edges]');
  const inspectorSlot = host.querySelector('[data-cv-inspector-slot]');
  const emptySlot = host.querySelector('[data-cv-empty]');
  const detachedBanner = host.querySelector('[data-cv-detached]');

  if (emptySlot) emptySlot.hidden = nodes.size > 0;

  updateNodes(nodesLayer, nodes);

  updateEdges(edgesLayer, nodes, edges);

  // Detached background processes warning pill (only when non-empty)
  if (detachedBanner) {
    const detached = ctx.state.detached || [];
    if (!detached.length) {
      detachedBanner.innerHTML = '';
      detachedBanner.hidden = true;
    } else {
      detachedBanner.hidden = false;
      detachedBanner.innerHTML = `<button type="button" class="cv-detached-pill" data-cv-toggle-detached>
            <i class="cv-live-dot is-warn"></i><span>${detached.length} 个后台脱钩进程</span>
          </button>
          ${cv.detachedOpen ? `<div class="cv-detached-popover">${detached.map(item => `<div class="cv-detached-row">
            <div><strong>${ctx.esc(item.connection_name || item.connection_id)}</strong><small>${item.alive ? '进程仍在运行' : '已退出'}${item.child_pid || item.runner_pid ? ` · PID ${ctx.esc(item.child_pid || item.runner_pid)}` : ''}</small></div>
            <div class="cv-detached-actions">${item.alive ? `<button type="button" class="secondary-button small-button" data-action="kill-detached" data-id="${ctx.esc(item.id)}">强杀</button>` : ''}<button type="button" class="text-button" data-action="dismiss-detached" data-id="${ctx.esc(item.id)}">清理</button></div>
          </div>`).join('')}</div>` : ''}`;
    }
  }

  // Inspector drawer
  if (inspectorSlot) {
    inspectorSlot.innerHTML = renderInspector();
    window.SummonAvatars?.hydrate?.(inspectorSlot);
  }

  if (!cv.initialized && nodes.size) {
    cv.initialized = true;
    requestAnimationFrame(() => fitView(host, false));
  } else {
    applyTransform(host);
  }
}

async function openInspector(nextInspector, host) {
  cv.inspector = nextInspector;
  cv.inspectorData = null;
  cv.inspectorLoading = false;
  if (nextInspector?.kind === 'execution') {
    cv.inspectorLoading = true;
    patchCanvasDom(host);
    try {
      const ref = nextInspector.exec.execution_ref;
      const detail = await ctx.api(ctx.executionPath(ref));
      if (cv.inspector === nextInspector) cv.inspectorData = detail;
    } catch { /* fallback to list summary */ }
    finally {
      if (cv.inspector === nextInspector) { cv.inspectorLoading = false; patchCanvasDom(host); }
    }
    return;
  }
  if (nextInspector?.kind === 'file') {
    cv.inspectorLoading = true;
    patchCanvasDom(host);
    try {
      const qs = nextInspector.revision ? `?revision=${encodeURIComponent(nextInspector.revision)}` : '';
      const detail = await ctx.api(`/api/files/${encodeURIComponent(nextInspector.file.id)}${qs}`);
      if (cv.inspector === nextInspector) cv.inspectorData = detail;
    } catch { /* fallback */ }
    finally {
      if (cv.inspector === nextInspector) { cv.inspectorLoading = false; patchCanvasDom(host); }
    }
    return;
  }
  patchCanvasDom(host);
}

function handleNodeClick(nodeId, host) {
  const node = cv.layoutNodes.get(nodeId);
  if (!node) return;
  cv.selectedNodeId = nodeId;

  if (node.kind === 'more') {
    cv.showAll.add(node.data.targetId);
    patchCanvasDom(host);
    return;
  }

  if (node.kind === 'execution') {
    void openInspector({ kind: 'execution', exec: node.data.exec, room: node.data.room, bot: node.data.bot }, host);
    return;
  }
  if (node.kind === 'memory') {
    void openInspector({ kind: 'memory', memory: node.data.memory, room: node.data.room, bot: node.data.bot }, host);
    return;
  }
  if (node.kind === 'file') {
    void openInspector({ kind: 'file', file: node.data.file, room: node.data.room, bot: node.data.bot }, host);
    return;
  }

  // Expandable container node (room, archive-bucket, bot, category)
  if (node.kind === 'bot' && node.data?.bot?.id) ensureBotDetail(node.data.bot.id, host, node.data.bot.revision ?? null);
  if (node.children.length) {
    if (cv.expanded.has(nodeId)) {
      cv.expanded.delete(nodeId);
    } else {
      cv.expanded.add(nodeId);
      // Smart 1-click unfold: if a Bot has only 1 category with <= 6 items, unfold it together.
      if (node.kind === 'bot' && node.children.length === 1 && node.children[0].children.length <= 6) {
        cv.expanded.add(node.children[0].id);
      }
    }
    patchCanvasDom(host);
    if (cv.expanded.has(nodeId)) focusSubtree(host, nodeId);
  } else if (node.kind === 'bot') {
    void openInspector({ kind: 'bot', botId: node.data.bot.id, room: node.data.room }, host);
  } else {
    patchCanvasDom(host);
  }
}

function bindHostEvents(host) {
  if (host._cvBound) return;
  host._cvBound = true;
  const stage = host.querySelector('[data-cv-stage]');

  stage.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    if (event.target.closest('.cv-node, .cv-controls, .cv-inspector, .cv-detached-slot')) return;
    cancelAnimationFrame(cv.animFrame);
    cv.dragging = true;
    cv.dragMoved = false;
    cv.dragStartX = event.clientX;
    cv.dragStartY = event.clientY;
    cv.panStartX = cv.x;
    cv.panStartY = cv.y;
    stage.classList.add('is-dragging');
    stage.setPointerCapture?.(event.pointerId);
  });

  stage.addEventListener('pointermove', event => {
    if (!cv.dragging) return;
    const dx = event.clientX - cv.dragStartX;
    const dy = event.clientY - cv.dragStartY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) cv.dragMoved = true;
    cv.x = cv.panStartX + dx;
    cv.y = cv.panStartY + dy;
    applyTransform(host);
  });

  const endDrag = event => {
    if (!cv.dragging) return;
    cv.dragging = false;
    stage.classList.remove('is-dragging');
    try { stage.releasePointerCapture?.(event.pointerId); } catch {}
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  stage.addEventListener('wheel', event => {
    if (event.target.closest('.cv-inspector, .cv-detached-popover')) return;
    event.preventDefault();
    cancelAnimationFrame(cv.animFrame);
    const isPinchOrMouseWheel = event.ctrlKey || event.metaKey || (event.deltaX === 0 && Math.abs(event.deltaY) >= 40 && !event.shiftKey);
    if (isPinchOrMouseWheel) {
      const rect = stage.getBoundingClientRect();
      const cx = event.clientX - rect.left;
      const cy = event.clientY - rect.top;
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.008 : 0.0016));
      const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, cv.scale * factor));
      const ratio = nextScale / cv.scale;
      cv.x = cx - (cx - cv.x) * ratio;
      cv.y = cy - (cy - cv.y) * ratio;
      cv.scale = nextScale;
    } else {
      const dx = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
      const dy = event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY;
      cv.x -= dx;
      cv.y -= dy;
    }
    applyTransform(host);
  }, { passive: false });

  host.addEventListener('click', event => handleCanvasClick(event, host, stage));
}

function renderShell() {
  const { icon } = ctx;
  return `<div class="canvas-overview-page" data-cv-host>
      ${globalThis.SummonPageNav?.('overview') || ''}
      <div class="cv-detached-slot" data-cv-detached hidden></div>
      <div class="cv-stage" data-cv-stage>
        <div class="cv-world" data-cv-world>
          <svg class="cv-edges" data-cv-edges aria-hidden="true"></svg>
          <div class="cv-nodes" data-cv-nodes></div>
        </div>
        <div class="cv-empty" data-cv-empty hidden>
          <p>还没有群聊，点击左上角新建群聊开始协作</p>
        </div>
      </div>
      <div class="cv-controls" role="toolbar" aria-label="画布控制">
        <button type="button" data-cv-ctrl="zoom-out" title="缩小" aria-label="缩小">−</button>
        <button type="button" class="cv-zoom-readout" data-cv-ctrl="zoom-reset" data-cv-zoom-label title="重置缩放">100%</button>
        <button type="button" data-cv-ctrl="zoom-in" title="放大" aria-label="放大">+</button>
        <span class="cv-ctrl-sep" aria-hidden="true"></span>
        <button type="button" data-cv-ctrl="fit" title="适应画面">适应</button>
        <button type="button" data-cv-ctrl="collapse-all" title="收起所有展开的层级">收起</button>
        <button type="button" data-action="more-list" data-kind="executions" data-endpoint="/api/executions?order=recent">更多执行记录</button>
        <span class="cv-ctrl-sep" aria-hidden="true"></span>
        <button type="button" data-action="new-bot" title="创建独立 Bot">${icon('plus', 14)}<span>Bot</span></button>
      </div>
      <div class="cv-inspector-slot" data-cv-inspector-slot></div>
    </div>`;
}

function mount(mainEl) {
  const host = mainEl?.querySelector('[data-cv-host]');
  if (!host || !ctx) return;
  const moreExecBtn = host.querySelector('[data-kind="executions"][data-action="more-list"]');
  if (moreExecBtn) moreExecBtn.hidden = !ctx.moreExecutions;
  bindHostEvents(host);
  patchCanvasDom(host);
}

function focusRoom(roomId) {
  if (!roomId) return;
  cv.expanded.add(`room:${roomId}`);
  cv.selectedNodeId = `room:${roomId}`;
  const host = document.querySelector('[data-cv-host]');
  if (host) {
    patchCanvasDom(host);
    focusSubtree(host, `room:${roomId}`);
  }
}

function focusBot(botId) {
  const inspector = { kind: 'bot', botId };
  const host = document.querySelector('[data-cv-host]');
  if (host) void openInspector(inspector, host);
  else cv.inspector = inspector;
}

function focusExecution(ref) {
  if (!ref || !ctx) return;
  const match = (ctx.state.executions || []).find(item => ctx.sameRef(item.execution_ref, ref));
  const roomId = match?.space?.kind === 'room' ? match.space.id : null;
  const botId = match?.execution_actor?.id || match?.bot_id || null;
  if (roomId) cv.expanded.add(`room:${roomId}`);
  if (roomId && botId) {
    cv.expanded.add(`bot:${roomId}:${botId}`);
    cv.expanded.add(`cat:execs:${roomId}:${botId}`);
    cv.selectedNodeId = `exec:${roomId}:${botId}:${ctx.refKey(ref)}`;
  }
  const host = document.querySelector('[data-cv-host]');
  const room = roomId ? ctx.roomById(roomId) : null;
  const bot = botId ? ctx.botById(botId) : null;
  const execObj = match || { execution_ref: ref, status: 'unknown' };
  if (host) {
    patchCanvasDom(host);
    if (cv.selectedNodeId) focusSubtree(host, cv.selectedNodeId);
    void openInspector({ kind: 'execution', exec: execObj, room, bot }, host);
  } else {
    cv.inspector = { kind: 'execution', exec: execObj, room, bot };
  }
}

function focusFile(fileId) {
  if (!fileId || !ctx) return;
  const file = (ctx.state.files || []).find(f => f.id === fileId) || { id: fileId, name: '资料' };
  const roomId = file.space?.kind === 'room' ? file.space.id : null;
  const botId = file.space?.kind === 'bot' ? file.space.id : null;
  if (roomId) {
    cv.expanded.add(`room:${roomId}`);
    cv.expanded.add(`cat:rfiles:${roomId}`);
    cv.selectedNodeId = `file:cat:rfiles:${roomId}:${fileId}`;
  }
  const host = document.querySelector('[data-cv-host]');
  const room = roomId ? ctx.roomById(roomId) : null;
  const bot = botId ? ctx.botById(botId) : null;
  if (host) {
    patchCanvasDom(host);
    if (cv.selectedNodeId) focusSubtree(host, cv.selectedNodeId);
    void openInspector({ kind: 'file', file, room, bot }, host);
  } else {
    cv.inspector = { kind: 'file', file, room, bot };
  }
}

function closeInspectorIfOpen() {
  if (!cv.inspector) return false;
  cv.inspector = null;
  cv.inspectorData = null;
  const host = document.querySelector('[data-cv-host]');
  if (host) patchCanvasDom(host);
  return true;
}

function resetInit() {
  cv.initialized = false;
}

globalThis.SummonCanvasOverview = {
  setContext,
  renderShell,
  mount,
  focusRoom,
  focusBot,
  focusExecution,
  focusFile,
  closeInspectorIfOpen,
  resetInit,
};

function updateNodes(nodesLayer, nodes) {
  // Diff nodes in place so CSS transforms animate smoothly on expand/collapse
  if (nodesLayer) {
    const existing = new Map([...nodesLayer.children].map(el => [el.dataset.nodeId, el]));
    for (const [id, el] of existing) {
      if (!nodes.has(id)) el.remove();
    }
    for (const node of nodes.values()) {
      let el = existing.get(node.id);
      const isSelected = cv.selectedNodeId === node.id;
      const className = `cv-node cv-kind-${node.kind}${node.expanded ? ' is-expanded' : ''}${node.live ? ' is-live' : ''}${isSelected ? ' is-selected' : ''}`;
      const inner = renderNodeInner(node);
      if (!el) {
        el = document.createElement('div');
        el.dataset.nodeId = node.id;
        el.dataset.nodeKind = node.kind;
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.className = className + ' is-entering';
        el.style.width = `${node.w}px`;
        el.style.minHeight = `${node.h}px`;
        el.style.transform = `translate3d(${node.x}px, ${node.y}px, 0)`;
        el.innerHTML = inner;
        nodesLayer.append(el);
        requestAnimationFrame(() => el.classList.remove('is-entering'));
      } else {
        if (el.className !== className) el.className = className;
        el.style.width = `${node.w}px`;
        el.style.minHeight = `${node.h}px`;
        el.style.transform = `translate3d(${node.x}px, ${node.y}px, 0)`;
        if (el._lastHtml !== inner) {
          el.innerHTML = inner;
          el._lastHtml = inner;
        }
      }
      el._lastHtml = inner;
    }
    window.SummonAvatars?.hydrate?.(nodesLayer);
  }
}

function updateEdges(edgesLayer, nodes, edges) {
  // Update SVG edges cleanly
  if (edgesLayer) {
    let maxX = 1200, maxY = 900;
    for (const n of nodes.values()) {
      maxX = Math.max(maxX, n.x + n.w + 200);
      maxY = Math.max(maxY, n.y + n.h + 200);
    }
    edgesLayer.setAttribute('width', String(maxX));
    edgesLayer.setAttribute('height', String(maxY));
    edgesLayer.setAttribute('viewBox', `0 0 ${maxX} ${maxY}`);

    const existing = new Map([...edgesLayer.children].map(el => [el.dataset.edgeId, el]));
    const nextIds = new Set(edges.map(e => e.id));
    for (const [id, el] of existing) if (!nextIds.has(id)) el.remove();
    for (const edge of edges) {
      let path = existing.get(edge.id);
      const d = bezierPath(edge);
      const cls = `cv-edge${edge.live ? ' is-live' : ''}`;
      if (!path) {
        path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.dataset.edgeId = edge.id;
        path.setAttribute('class', cls);
        path.setAttribute('d', d);
        edgesLayer.append(path);
      } else {
        if (path.getAttribute('class') !== cls) path.setAttribute('class', cls);
        if (path.getAttribute('d') !== d) path.setAttribute('d', d);
      }
    }
  }
}

async function handleCanvasClick(event, host, stage) {
  if (event.target.closest('[data-cv-edit-file]') && cv.inspectorData) {
    event.stopPropagation();
    return ctx.openFileEdit(cv.inspectorData).catch(error => ctx.toast(error.message, true));
  }
  const enterRoom = event.target.closest('[data-cv-enter-room]');
  if (enterRoom) {
    event.stopPropagation();
    return ctx.selectRoom(enterRoom.dataset.cvEnterRoom);
  }
  const inspectBot = event.target.closest('[data-cv-inspect-bot]');
  if (inspectBot) {
    event.stopPropagation();
    const r = inspectBot.dataset.cvRoomId ? ctx.roomById(inspectBot.dataset.cvRoomId) : null;
    return void openInspector({ kind: 'bot', botId: inspectBot.dataset.cvInspectBot, room: r }, host);
  }
  const closeIns = event.target.closest('[data-cv-close-inspector]');
  if (closeIns) {
    cv.inspector = null; cv.inspectorData = null;
    patchCanvasDom(host);
    return;
  }
  const stopBtn = event.target.closest('[data-cv-stop-exec]');
  if (stopBtn) {
    stopBtn.disabled = true;
    try {
      await ctx.api('/api/executions/stop', 'POST', { targets: [{ kind: stopBtn.dataset.cvStopKind, id: stopBtn.dataset.cvStopExec }] });
      ctx.toast('已发送打断请求');
      await ctx.refresh();
      if (cv.inspector?.kind === 'execution') void openInspector(cv.inspector, host);
    } catch (err) { ctx.toast(err.message, true); }
    return;
  }
  const revBtn = event.target.closest('[data-cv-file-rev]');
  if (revBtn && cv.inspector?.kind === 'file') {
    void openInspector({ ...cv.inspector, revision: Number(revBtn.dataset.cvFileRev) }, host);
    return;
  }
  const toggleDetached = event.target.closest('[data-cv-toggle-detached]');
  if (toggleDetached) {
    cv.detachedOpen = !cv.detachedOpen;
    patchCanvasDom(host);
    return;
  }
  const ctrl = event.target.closest('[data-cv-ctrl]');
  if (ctrl) {
    const op = ctrl.dataset.cvCtrl;
    const rect = stage.getBoundingClientRect();
    const cx = rect.width / 2, cy = rect.height / 2;
    if (op === 'zoom-in' || op === 'zoom-out' || op === 'zoom-reset') {
      const target = op === 'zoom-reset' ? 1 : Math.min(MAX_SCALE, Math.max(MIN_SCALE, cv.scale * (op === 'zoom-in' ? 1.22 : 1 / 1.22)));
      const ratio = target / cv.scale;
      animateCamera(host, cx - (cx - cv.x) * ratio, cy - (cy - cv.y) * ratio, target, 240);
    } else if (op === 'fit') {
      fitView(host, true);
    } else if (op === 'collapse-all') {
      cv.expanded.clear();
      cv.inspector = null;
      cv.selectedNodeId = null;
      patchCanvasDom(host);
      fitView(host, true);
    }
    return;
  }

  const nodeEl = event.target.closest('.cv-node');
  if (nodeEl) {
    handleNodeClick(nodeEl.dataset.nodeId, host);
    return;
  }

  // Click empty canvas closes inspector/detached popover if not a drag
  if (!cv.dragMoved && event.target.closest('[data-cv-stage]') && !event.target.closest('.cv-inspector, .cv-controls, .cv-detached-slot')) {
    let changed = false;
    if (cv.inspector) { cv.inspector = null; cv.inspectorData = null; changed = true; }
    if (cv.detachedOpen) { cv.detachedOpen = false; changed = true; }
    if (changed) patchCanvasDom(host);
  }
}
