import { api, openModal } from './commands.js';
import { $, $$, esc, formatTime } from './dom.js';
import { nameOf, ownerName } from './identity.js';
import { refLabel } from './message-parts.js';
import { botOptions, field, selectField } from './modals.js';
import { botById, roomById, roomRef, state, ui } from './state.js';

export function wakeupById(id) {
  return (state.wakeups || []).find(item => item.id === id)
    || (ui.roomWakeups || []).find(item => item.id === id);
}
export function wakeupRequest(item, data) { return api('/api/wakeups','POST',{ bot:{ kind:'bot', id:item.bot_id }, id:item.id, revision:item.revision, ...data }); }

export function openWakeupEdit(item, roomId) {
  const rule = item?.rule;
  if (rule?.kind === 'room_base') {
    const count = rule.message_count;
    openModal('基础关注', '', selectField('关注范围','mode',[{value:'all',label:'所有消息'},{value:'mentions',label:count ? '@ 或回复' : '仅 @ 或回复'}],rule.mode) +
      (count ? field('累计多少条新消息后回看','message_count',count,{ type:'number', min:1, step:1, required:true }) : ''), data =>
      wakeupRequest(item,{ event_or_time:{ ...rule, mode:data.get('mode'), ...(count && { message_count:Number(data.get('message_count')) }) } }));
    return;
  }
  const selectedRoomId = item ? rule?.room?.id || rule?.room || (rule?.scope?.kind === 'room' ? rule.scope.id : '') : roomId;
  const room = roomById(selectedRoomId);
  const botsIn = scopedRoom => scopedRoom ? botOptions().filter(bot => scopedRoom.members.includes(bot.value)) : botOptions();
  const bots = botsIn(room);
  const rooms = [{ value:'',label:'全部可访问空间' }, ...state.rooms
    .filter(room => !item || room.members.includes(item.bot_id) || room.id === selectedRoomId)
    .map(value => ({ value:value.id,label:value.name }))];
  if (selectedRoomId && !rooms.some(option => option.value === selectedRoomId)) rooms.push({ value:selectedRoomId,label:'当前会话范围' });
  const next = rule?.at ? new Date(rule.at) : null;
  const refId = rule?.ref?.id || '';
  const localTime = next && Number.isFinite(next.valueOf()) ? new Date(next.valueOf() - next.getTimezoneOffset() * 60000).toISOString().slice(0,16) : '';
  const kind = rule?.kind || 'event';
  const author = rule?.author?.id;
  const eventTypes = ['message','file.revised','call.receipt'];
  const intervalMinutes = rule?.interval_ms ? String(rule.interval_ms / 60000) : '';
  openModal(item ? '编辑订阅' : '新增订阅或提醒', '', (item ? '' : selectField('订阅类型','kind',[
    { value:'event',label:'事件订阅' },{ value:'time',label:'定时提醒' },
  ],kind)) + (item ? '' : selectField('接收 Bot','bot',[{value:'',label:'选择 Bot'},...bots],bots[0]?.value ?? '')) +
    selectField('会话范围','room',rooms,selectedRoomId || '') + `<div class="form-row" data-wakeup-kind="event">
    ${field('事件类型','event_type',rule?.type || 'message',{ list:'wakeup-event-types' })}
    <datalist id="wakeup-event-types">${eventTypes.map(value => `<option value="${value}"></option>`).join('')}</datalist>
    ${selectField('作者','author',[],author || '')}</div>
    <div class="form-row" data-wakeup-kind="event">
    ${field('对象类型','ref_kind',rule?.ref?.kind || '',{ placeholder:'选填' })}
    ${field('对象 ID','ref_id',refId,{ placeholder:'选填' })}</div>
    <div class="form-row" data-wakeup-kind="time">${field('提醒时间','at',localTime,{ type:'datetime-local' })}
    ${field('重复间隔（分钟）','interval',intervalMinutes,{ type:'number',step:'any' })}</div>`, async data => {
    const chosen = data.get('kind') || kind, roomId = data.get('room');
    let event_or_time;
    if (chosen === 'time') {
      const at = new Date(data.get('at')), minutes = data.get('interval');
      const interval = minutes === intervalMinutes && rule?.interval_ms ? rule.interval_ms : Math.round(Number(minutes) * 60000);
      if (!Number.isFinite(at.valueOf())) throw new Error('请选择提醒时间。');
      if (minutes && (!Number.isSafeInteger(interval) || interval < 1000)) throw new Error('重复间隔至少为 1 秒。');
      const scope = roomId ? roomRef(roomId) : rule?.scope?.kind !== 'room' ? rule?.scope : null;
      event_or_time = { kind:'time', at:at.toISOString(), ...(minutes ? { interval_ms:interval } : {}), ...(scope ? { scope } : {}) };
    } else {
      const author = data.get('author'), refKind = data.get('ref_kind').trim(), refId = data.get('ref_id').trim();
      if (Boolean(refKind) !== Boolean(refId)) throw new Error('请选择对象类型并填写对应的 ID。');
      const identity = author === rule?.author?.id ? rule.author : { kind:author === 'user' ? 'user' : 'bot',id:author };
      event_or_time = { kind:'event', type:data.get('event_type').trim(), ...(roomId ? { room:roomId } : {}),
        ...(author ? { author:identity } : {}), ...(refKind ? { ref:{ kind:refKind,id:refId } } : {}) };
    }
    if (item) await wakeupRequest(item,{ event_or_time });
    else {
      if (!data.get('bot')) throw new Error('请选择接收 Bot。');
      await api('/api/wakeups','POST',{ bot:{ kind:'bot',id:data.get('bot') }, event_or_time });
    }
  });
  const form = $('#modal-form');
  const showKind = () => { for (const row of $$('[data-wakeup-kind]',form)) row.hidden = row.dataset.wakeupKind !== (form.elements.kind?.value || kind); };
  form.elements.kind?.addEventListener('change', showKind); showKind();
  const updatePeople = (initial = false) => {
    const options = botsIn(roomById(form.elements.room.value));
    const populate = (name, choices, value) => {
      const element = form.elements[name];
      if (!element) return;
      element.replaceChildren(...choices.map(item => new Option(item.label,item.value)));
      element.value = choices.some(item => item.value === value) ? value : '';
    };
    const authors = [{value:'',label:'任意'},{value:'user',label:ownerName()},...options];
    if (author && !authors.some(item => item.value === author)) authors.push({ value:author,label:author + ' · 当前作者' });
    populate('bot',[{value:'',label:'选择 Bot'},...options],form.elements.bot?.value);
    populate('author',authors,initial ? author || '' : form.elements.author.value);
  };
  form.elements.room.addEventListener('change', () => updatePeople());
  updatePeople(true);
}

function describeWakeup(rule) {
  if (rule.kind === 'room_base') return rule.mode === 'all' ? '所有消息' :
    rule.message_count ? `@ 或回复，或累计 ${rule.message_count} 条新消息` : '仅 @ 或回复';
  if (rule.kind === 'event') return [rule.type === 'message' ? '消息' : rule.type, !rule.room && '所有可访问会话',
    rule.author && '作者 · ' + nameOf(rule.author.id), rule.ref && refLabel(rule.ref)].filter(Boolean).join(' · ');
  return formatTime(rule.at,true) + (rule.interval_ms ? ' · 每 ' + rule.interval_ms / 60000 + ' 分钟' : ' · 单次');
}

function formatPreciseTime(value) {
  if (!value) return '—';
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return String(value);
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(time);
}

function describeWakeupRun(run) {
  const outcomeLabels = {
    pending: '待处理',
    sent_message: '已发群报',
    opened_session: '已开任务',
    quiet_no_action: '静默无动作',
    failed: '处理失败',
  };
  const label = outcomeLabels[run.outcome] || run.outcome;
  const parts = [];
  if (run.scheduled_at) parts.push(`触发 ${formatPreciseTime(run.scheduled_at)}`);
  if (run.enqueued_at) parts.push(`入队 ${formatPreciseTime(run.enqueued_at)}`);
  parts.push(`消费 ${run.consumed_at ? formatPreciseTime(run.consumed_at) : '待消费'}`);
  parts.push(`结果 ${label}${run.misfired ? '（迟到补发）' : ''}${run.error ? ' · ' + run.error : ''}`);
  return parts.join(' · ');
}

export function renderWakeupRow(item) {
  const latestRun = Array.isArray(item.recent_runs) && item.recent_runs[0];
  return `<div class="wakeup-row"><div class="wakeup-copy"><strong>${esc(nameOf(item.bot_id))}</strong><span>${esc(describeWakeup(item.rule))}</span>
    ${item.rule.room && ui.view !== 'chat' ? `<small>${esc(roomById(item.rule.room)?.name || item.rule.room)}</small>` : ''}
    ${item.archived ? '<small>单次已归档</small>' : ''}
    ${item.disabled_reason === 'scope_unavailable' ? '<small>范围失权已自动停用</small>' : ''}
    ${item.skipped_count ? `<small>停机跳过 ${esc(item.skipped_count)} 次</small>` : ''}
    ${latestRun ? `<small class="wakeup-run">最近回执：${esc(describeWakeupRun(latestRun))}</small>` : ''}
    ${botById(item.bot_id)?.enabled === false ? '<small>Bot 已暂停</small>' : ''}</div>
    ${item.archived ? '' : `<button class="text-button" data-action="edit-wakeup" data-id="${esc(item.id)}">编辑</button>
    <button class="text-button" data-action="toggle-wakeup" data-id="${esc(item.id)}">${item.enabled ? '停用' : '启用'}</button>`}
    ${item.rule.kind !== 'room_base' ? `<button class="text-button" data-action="delete-wakeup" data-id="${esc(item.id)}">删除</button>` : ''}</div>`;
}
