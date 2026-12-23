import { page } from './contract.mjs';

function sessionReceiptPreview(platform, session, context) {
  if (!session?.latest_call_id) return '';
  const call = platform.store.get('platform-calls', session.latest_call_id);
  if (!call) return '';
  const texts = [];
  if (call.result_ref?.kind === 'event') {
    const event = platform.store.get('platform-events', call.result_ref.id);
    if (event && platform.visibility.canReadEvent(event, context)) {
      const out = event.result?.output;
      if (typeof out === 'string') texts.push(out);
      else if (out && typeof out === 'object') {
        if (typeof out.text === 'string') texts.push(out.text);
        if (typeof out.stdout === 'string') texts.push(out.stdout);
        if (typeof out.stderr === 'string') texts.push(out.stderr);
      }
      if (typeof event.result?.error === 'string') texts.push(event.result.error);
    }
  }
  const callOut = call.result?.output;
  if (typeof callOut === 'string') texts.push(callOut);
  else if (callOut && typeof callOut === 'object') {
    if (typeof callOut.text === 'string') texts.push(callOut.text);
    if (typeof callOut.stdout === 'string') texts.push(callOut.stdout);
  }
  return texts.join('\n');
}

function searchableTexts(platform, kind, item, context) {
  switch (kind) {
    case 'event': {
      const out = item.result?.output;
      return [
        item.id, item.roomId, item.room_name, item.senderId, item.senderName,
        item.content, item.text, item.type, item.call_id, item.work_summary,
        ...(Array.isArray(item.attachments) ? item.attachments.map(att => att?.name) : []),
        typeof out === 'string' ? out : null,
        out?.text, out?.stdout, out?.stderr, item.result?.error,
      ];
    }
    case 'session':
      return [
        item.id, item.engine, item.work_summary, item.status,
        item.origin_room?.id, item.origin_room_name, item.last_error?.message,
        sessionReceiptPreview(platform, item, context),
      ];
    case 'conversation':
      return [item.id, item.room_name, item.space?.id, item.status];
    case 'room':
      return [item.id, item.name, item.lastMessage?.content];
    case 'call':
      return [item.id, item.tool, item.status, item.target?.id];
    case 'capability':
      return [
        item.id, item.name, item.description, item.owner_bot, item.owner_name, item.room_id,
        ...(Array.isArray(item.env_slots) ? item.env_slots : []),
      ];
    case 'knowledge':
      return [item.id, item.path, item.title, item.summary, item._text];
    case 'vault':
      return [item.id, item.name, item.category, item.note, ...(item.fields || []).flatMap(f => [f.key, f.label, f.env_name, f.placeholder])];
    case 'tension':
      return [item.id, item.domain, item.subject, item.summary, item.deliverable, item.status, item.room_id, item.delivery_owner, item.owner_hint];
    case 'idea':
      return [item.id, item.domain, item.subject, item.title, item.summary, item.suggested_action, item.status, item.room_id];
    default:
      return [item.id, item.name, item.path, item.content, item.text, item.public_duty, item.role_id, item.summary, item.work_summary];
  }
}

export function compactId(value) {
  return typeof value === 'string' && value.length >= 24 && /^[0-9a-f-]{24,}$/i.test(value) ? value.slice(0, 8) : value;
}

const compactRef = ref => (ref && typeof ref === 'object' && typeof ref.id === 'string'
  ? { kind: ref.kind, id: compactId(ref.id) }
  : ref);
const clipText = (value, max = 180) => {
  if (typeof value !== 'string') return '';
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};
const summarizeCallResult = res => {
  if (!res || typeof res !== 'object') return null;
  const err = res.error?.message || (typeof res.error === 'string' ? res.error : null) || res.output?.stderr;
  if (err) return clipText(String(err), 160);
  const out = res.output?.stdout || (typeof res.output === 'string' ? res.output : null) || res.detail || res.message || res.guidance;
  if (out) return clipText(String(out), 160);
  if (res.status) return String(res.status);
  return null;
};

function projectResults(platform, kind, filtered) {
  let projected = filtered;
  if (kind === 'session') {
    projected = filtered.map(item => ({
      kind: 'session',
      id: compactId(item.id),
      engine: item.engine,
      status: item.status,
      owner_bot_id: item.bot_id ?? item.execution_actor?.id ?? null,
      ...(item.task_id ? { task_id: compactId(item.task_id) } : {}),
      ...(item.origin_room ? { origin_room: item.origin_room } : {}),
      ...(item.origin_room_name ? { origin_room_name: item.origin_room_name } : {}),
      ...(item.work_summary ? { work_summary: item.work_summary } : {}),
      ...(item.live_progress ? { live_progress: clipText(item.live_progress, 120) } : {}),
      ...(item.waiting_reason ? { waiting_reason: clipText(item.waiting_reason, 120) } : {}),
      ...(item.last_error ? { last_error: clipText(item.last_error, 140) } : {}),
      ...(item.pending_requests?.length ? { pending_requests: item.pending_requests } : {}),
      can_steer: Boolean(item.can_steer),
      ...(item.steer_mode ? { steer_mode: item.steer_mode } : {}),
      can_continue: Boolean(item.can_continue),
      can_stop: Boolean(item.can_stop),
      ...(item.created_at ? { created_at: item.created_at } : {}),
      ...(item.updated_at ? { updated_at: item.updated_at } : {}),
    }));
  } else if (kind === 'call') {
    projected = filtered.map(item => {
      const summary = summarizeCallResult(item.result);
      return {
        kind: 'call',
        id: compactId(item.id),
        tool: item.tool,
        status: item.status,
        submitted_by: item.submitted_by?.id === 'user' ? 'user' : platform.actorLabel(item.submitted_by?.id),
        ...(item.target ? { target: compactRef(item.target) } : {}),
        ...(summary ? { summary } : {}),
        ...(item.result?.exit_code !== undefined ? { exit_code: item.result.exit_code } : {}),
        ...(item.result?.executed === false ? { executed: false } : {}),
        ...(item.result_ref ? { result_ref: compactRef(item.result_ref) } : {}),
        result_access: item.result_access,
      };
    });
  } else if (kind === 'event') {
    projected = filtered.map(item => {
      const isMsg = !item.type || item.type === 'message';
      const text = clipText(item.content ?? item.text ?? '', 220);
      const details = clipText(item.details ?? '', 180);
      return {
        kind: 'event',
        id: Number.isSafeInteger(item.sequence) && isMsg ? `#${item.sequence}` : compactId(item.id),
        ...(Number.isSafeInteger(item.sequence) ? { sequence: item.sequence } : {}),
        type: item.type || 'message',
        ...(item.room_name ? { room_name: item.room_name } : {}),
        ...(item.senderName ? { sender: item.senderName } : item.author?.id ? { sender: platform.actorLabel(item.author.id) } : {}),
        ...(text ? { text } : {}),
        ...(details ? { details } : {}),
        ...(item.work_summary ? { work_summary: item.work_summary } : {}),
        ...(item.taskId || item.task_id ? { task_id: compactId(item.taskId || item.task_id) } : {}),
        ...(item.target ? { target: compactRef(item.target) } : {}),
        ...(item.status ? { status: item.status } : {}),
        time: item.createdAt || item.time || null,
      };
    });
  } else if (kind === 'wait') {
    projected = filtered.map(item => ({
      kind: 'wait',
      id: compactId(item.id),
      call_id: compactId(item.call_id),
      status: item.status,
      ...(item.target ? { target: compactRef(item.target) } : {}),
      ...(item.updated_at || item.created_at ? { time: item.updated_at || item.created_at } : {}),
    }));
  }
  return projected;
}

export function pageResources(platform, { kind, query, cursor, pageLimit, context }, items) {
  if (items?.items) items = items.items;
  const tokens = (query?.trim().toLowerCase() || '').split(/\s+/).filter(Boolean);
  const filtered = (tokens.length ? items.filter(item => {
    const haystack = searchableTexts(platform, kind, item, context)
      .filter(value => typeof value === 'string' && value.length > 0)
      .join('\n')
      .toLowerCase();
    return tokens.every(token => haystack.includes(token));
  }) : items).map(item => {
    if (item && typeof item === 'object' && '_text' in item) {
      const { _text, ...cleanItem } = item;
      return cleanItem;
    }
    return item;
  });
  const projected = projectResults(platform, kind, filtered);
  const paged = page(projected, cursor, pageLimit);
  // Cap find() response size (~24KB) so no list query can blow up main-chat context.
  if (['call', 'event', 'session', 'wait', 'wakeup'].includes(kind) && Array.isArray(paged.items) && paged.items.length > 1) {
    const MAX_FIND_BYTES = 24_000;
    const kept = [];
    let usedBytes = 0;
    for (const item of paged.items) {
      const size = JSON.stringify(item).length + 2;
      if (kept.length > 0 && usedBytes + size > MAX_FIND_BYTES) break;
      kept.push(item);
      usedBytes += size;
    }
    if (kept.length < paged.items.length) {
      return {
        items: kept,
        next_cursor: kept.at(-1).id,
        hint: '列表已按摘要与体积分页；如需查看单条完整结果，请调 summon_read({ref:{kind,id}}) 读取。',
      };
    }
  }
  return paged;
}
