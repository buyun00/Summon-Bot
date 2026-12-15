export function captureChatScroll(messages) {
  if (!messages) return null;
  const top = messages.getBoundingClientRect().top;
  const item = [...messages.querySelectorAll('[data-message-id],[data-agent-run-id]')].find(node => node.getBoundingClientRect().bottom > top);
  const visible = messages.clientHeight > 0, tracking = messages._summonChatScroll;
  const nearBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 40;
  return {
    top: messages.scrollTop,
    visible,
    atBottom: visible && (nearBottom || !!tracking?.followBottom),
    anchor: item && { attribute: item.hasAttribute('data-message-id') ? 'data-message-id' : 'data-agent-run-id', id: item.dataset.messageId || item.dataset.agentRunId, offset: item.getBoundingClientRect().top - top },
    outputs: [...messages.querySelectorAll('.agent-tool-body[id]')].map(body => ({ id: body.id, positions: [...body.querySelectorAll('pre')].map(pre => ({ top: pre.scrollTop, left: pre.scrollLeft })) })),
  };
}
export function restoreChatScroll(messages, saved) {
  if (!messages || !saved) return;
  messages.scrollTop = saved.atBottom ? messages.scrollHeight : saved.top;
  if (!saved.atBottom && saved.anchor) {
    const item = [...messages.querySelectorAll(`[${saved.anchor.attribute}]`)].find(node => node.getAttribute(saved.anchor.attribute) === saved.anchor.id);
    if (item) {
      const rawZoom = parseFloat(document.documentElement.style.getPropertyValue('--ui-zoom'));
      const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
      messages.scrollTop += (item.getBoundingClientRect().top - messages.getBoundingClientRect().top - saved.anchor.offset) / zoom;
    }
  }
  for (const output of saved.outputs) {
    const body = document.getElementById(output.id);
    if (body) [...body.querySelectorAll('pre')].forEach((pre, index) => {
      const position = output.positions[index];
      if (position) { pre.scrollTop = position.top; pre.scrollLeft = position.left; }
    });
  }
}

function trackManualScroll(messages, tracking, { pause, isResizing, isAnimating }) {
  let pointerY = null, draggingScrollbar = false;
  const onScroll = () => {
    if (isResizing()) return;
    const top = messages.scrollTop;
    const distance = messages.scrollHeight - top - messages.clientHeight;
    if (distance < 36) tracking.followBottom = true;
    else if (!isAnimating() && (draggingScrollbar || top < tracking.lastTop - 2)) tracking.followBottom = false;
    tracking.lastTop = top;
  };
  messages.addEventListener('scroll', onScroll, { passive: true });
  const onWheel = event => { if (event.deltaY < 0) pause(); };
  const onPointerDown = event => {
    pointerY = event.clientY;
    draggingScrollbar = event.pointerType === 'mouse' && event.clientX >= messages.getBoundingClientRect().right - 18;
    if (draggingScrollbar) pause();
  };
  const onPointerMove = event => { if (pointerY !== null && event.clientY - pointerY > 5) pause(); };
  const onPointerEnd = () => { pointerY = null; draggingScrollbar = false; };
  const onKey = event => { if (['ArrowUp','PageUp','Home'].includes(event.key)) pause(); };
  messages.addEventListener('wheel', onWheel, { passive: true });
  messages.addEventListener('pointerdown', onPointerDown, { passive: true });
  messages.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerEnd, { passive: true });
  window.addEventListener('pointercancel', onPointerEnd, { passive: true });
  messages.addEventListener('keydown', onKey);
  return () => {
    messages.removeEventListener('scroll', onScroll);
    messages.removeEventListener('wheel', onWheel);
    messages.removeEventListener('pointerdown', onPointerDown);
    messages.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerEnd);
    window.removeEventListener('pointercancel', onPointerEnd);
    messages.removeEventListener('keydown', onKey);
  };
}

export function installChatScrollTracking(messages, followBottom) {
  if (messages._summonChatScroll) {
    messages._summonChatScroll.followBottom = followBottom;
    messages._summonChatScroll.lastTop = messages.scrollTop;
    messages._summonChatScroll.schedule();
    return;
  }
  let frame = 0, scrollFrom = 0, scrollStarted = 0, resizing = false;
  const tracking = { followBottom, lastTop: messages.scrollTop, stopped: false };
  const pinToBottomSync = () => {
    if (tracking.stopped || !messages.isConnected || !messages.clientHeight || !tracking.followBottom || scrollStarted) return;
    const end = Math.max(0, messages.scrollHeight - messages.clientHeight);
    if (Math.abs(end - messages.scrollTop) <= 1) return;
    resizing = true;
    messages.scrollTop = end;
    tracking.lastTop = end;
    resizing = false;
  };
  const schedule = () => {
    if (tracking.stopped || !tracking.followBottom) return;
    if (!scrollStarted) {
      pinToBottomSync();
      return;
    }
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (tracking.stopped || !messages.isConnected || !messages.clientHeight || !tracking.followBottom) return;
      const end = Math.max(0, messages.scrollHeight - messages.clientHeight);
      const progress = scrollStarted ? Math.min(1, (performance.now() - scrollStarted) / 300) : 1;
      messages.scrollTop = scrollFrom + (end - scrollFrom) * (1 - (1 - progress) ** 3);
      tracking.lastTop = messages.scrollTop;
      if (progress < 1) schedule(); else scrollStarted = 0;
    });
  };
  const pause = () => {
    tracking.followBottom = false;
    scrollStarted = 0;
    cancelAnimationFrame(frame);
    frame = 0;
  };
  const detachManualScroll = trackManualScroll(messages, tracking, {
    pause, isResizing: () => resizing, isAnimating: () => Boolean(scrollStarted),
  });
  messages.addEventListener('load', schedule, true);
  messages.addEventListener('error', schedule, true);
  // Adjust scrollTop synchronously inside ResizeObserver (before Paint) to prevent 1-frame vertical bounce during window resize.
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(pinToBottomSync) : null;
  observer?.observe(messages);
  const composer = messages.parentElement.querySelector('.composer-wrap');
  if (composer) observer?.observe(composer);
  tracking.schedule = schedule;
  tracking.toBottom = (smooth = false) => {
    tracking.followBottom = true;
    scrollFrom = messages.scrollTop;
    scrollStarted = smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? performance.now() : 0;
    schedule();
  };
  tracking.stop = () => {
    tracking.stopped = true; cancelAnimationFrame(frame); observer?.disconnect();
    detachManualScroll();
    messages.removeEventListener('load', schedule, true);
    messages.removeEventListener('error', schedule, true);
    delete messages._summonChatScroll;
  };
  messages._summonChatScroll = tracking;
  schedule();
}
