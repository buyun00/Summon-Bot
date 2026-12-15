'use strict';

globalThis.SummonWebhooks = function createWebhookControls({
  roomPath, roomById, isArchivedRoom, botById, nameOf, field, selectField, esc, formatTime,
}) {
  const hookPath = (roomId, id) => `${roomPath(roomId)}/webhooks/${encodeURIComponent(id)}`;

  function preferredUrl(item) {
    if (item?.hub_url) return item.hub_url;
    if (item?.short_path) return `${location.origin}${item.short_path}`;
    if (item?.ingest_path) return `${location.origin}${item.ingest_path}`;
    return '';
  }

  function openToken(openModal, res, title) {
    const hook = res?.webhook || {};
    const primaryUrl = res?.hub_url || preferredUrl(hook) || `${location.origin}${res?.ingest_path || ''}`;
    const localUrl = res?.ingest_path ? `${location.origin}${res.ingest_path}` : '';
    const curlExample = res?.curl_example || `curl -X POST "${primaryUrl}" -H "Content-Type: application/json" -H "X-Webhook-Token: ${res.token}" -H "X-Idempotency-Key: evt-001" -d '{"title":"测试通知","body":"已接入 Summon Bot"}'`;
    const urlLabel = res?.hub_url ? '公网中枢短链（推荐 · 离线自动补推）' : '入站短链地址（绑定云端中枢后自动获得公网短链）';
    openModal(title, hook.name || '', `
      <div class="webhook-created-box">
        <label class="form-field"><span>${urlLabel}</span><input type="text" readonly value="${esc(primaryUrl)}" onclick="this.select()"></label>
        <label class="form-field"><span>独立 Token（支持 X-Webhook-Token / Bearer / ?token=）</span><input type="text" readonly value="${esc(res.token)}" onclick="this.select()"></label>
        <label class="form-field"><span>调用示例（兼容 JSON 与纯文本）</span><textarea rows="4" readonly onclick="this.select()">${esc(curlExample)}</textarea></label>
        ${res?.hub_url && localUrl ? `<label class="form-field"><span>本机直连地址（可选）</span><input type="text" readonly value="${esc(localUrl)}" onclick="this.select()"></label>` : ''}
      </div>`, async () => {}, '我已保存');
  }

  function formHtml(room, initial = {}) {
    const botOptions = (room.members || []).filter(m => m !== 'user' && botById(m)).map(id => ({ value: id, label: nameOf(id) }));
    const modeVal = initial.mode || 'notify';
    const botVal = Object.hasOwn(initial, 'bot_id') ? (initial.bot_id || '') : (room.lead_bot_id || '');
    const pushChecked = initial.push_apns !== false ? ' checked' : '';
    const modeField = selectField('入站模式', 'mode', [
      { value: 'notify', label: '静默通知（notify · 直入群并推送手机，不唤醒 Bot）' },
      { value: 'event', label: 'AI 事件（event · 私密投递给指定 Bot 提炼后发群）' },
    ], modeVal);
    const botField = selectField('归属 / 处理 Bot', 'bot_id', [
      { value: '', label: '默认（notify 用系统名义，event 用群主控）' },
      ...botOptions,
    ], botVal);
    const pushField = `<label class="form-field member-choice"><input type="checkbox" name="push_apns"${pushChecked}><span>静默通知同时触发手机 APNs 推送</span></label>`;
    const hintField = `<label class="form-field"><span>AI 处理说明（仅 event 模式生效，可选）</span><textarea name="instructions" rows="3" maxlength="1000" placeholder="例如：把 TeslaMate 行程 JSON 总结成自然口语发到群里，重点提起终点、耗时和续航达成率">${esc(initial.instructions || '')}</textarea></label>`;
    return field('名称', 'name', initial.name || '', { required: true, placeholder: '例如：TeslaMate 行程入站 / CI 构建通知' }) + modeField + botField + pushField + hintField;
  }

  function openEditor(roomId, item, { openModal, api, toast, loadCurrent, render }) {
    const room = roomById(roomId);
    if (!room || isArchivedRoom(room)) return;
    const meta = item ? `<div class="webhook-edit-meta">
      <div class="webhook-url-line"><span>短链地址</span><code>${esc(preferredUrl(item))}</code></div>
      <div class="webhook-url-line"><span>Token 预览</span><code>${esc(item.token_preview || 'whk_****')}</code></div>
    </div>` : '';
    const save = async data => {
      const payload = {
        name: String(data.get('name') || '').trim(),
        mode: String(data.get('mode') || item?.mode || 'notify'),
        bot_id: String(data.get('bot_id') || '') || null,
        push_apns: data.get('push_apns') === 'on',
        instructions: String(data.get('instructions') || '').trim(),
      };
      const res = item
        ? await api(hookPath(room.id, item.id), 'PATCH', payload)
        : await api(`${roomPath(room.id)}/webhooks`, 'POST', payload);
      if (item) toast('已保存 Webhook 配置');
      await loadCurrent();
      render();
      if (!item && res?.token) setTimeout(() => openToken(openModal, res, 'Webhook 已创建（Token 仅显示一次）'), 60);
    };
    openModal(item ? '编辑入站 Webhook' : '新建入站 Webhook', item ? item.name : room.name,
      meta + formHtml(room, item), save, item ? '保存修改' : '创建 Webhook');
  }

  async function openLogs(roomId, item, { api, openModal }) {
    const res = await api(`${hookPath(roomId, item.id)}/logs?limit=20`);
    const logs = Array.isArray(res?.items) ? res.items : [];
    const sourceLabel = src => ({ hub: '中枢直达', hub_replay: '中枢补推', local: '本机直连', test: '测试' }[src] || src || '本机');
    const statusLabel = row => row.status === 'ok' ? '成功' : row.status === 'deduplicated' ? '已去重' : `失败（${row.error_code || row.http_status || 'error'}）`;
    const rowsHtml = logs.length
      ? `<div class="webhook-logs-list">${logs.map(row => `<div class="webhook-log-item is-${esc(row.status || 'ok')}">
          <div class="webhook-log-head">
            <span class="settings-pill">${esc(sourceLabel(row.source))}</span>
            <strong class="webhook-log-status">${esc(statusLabel(row))}</strong>
            <span class="webhook-log-time">${esc(formatTime(row.at, true))}</span>
          </div>
          ${row.queued_at ? `<div class="webhook-log-sub">离线暂存于 ${esc(formatTime(row.queued_at, true))}，上线后自动补推</div>` : ''}
          ${row.error_message ? `<div class="webhook-log-err">${esc(row.error_message)}</div>` : ''}
          ${row.preview ? `<code class="webhook-log-preview">${esc(row.preview)}</code>` : ''}
        </div>`).join('')}</div>`
      : '<p class="panel-empty">暂无触发记录</p>';
    openModal('最近触发记录', `${item.name} · ${item.short_id || ''}`, rowsHtml, async () => {}, '关闭');
  }

  function rotateToken(roomId, { id, name }, { openModal, api, loadCurrent, render }) {
    openModal('轮换 Webhook Token', name, '<p>轮换后旧 Token 将立即失效（中枢路由同步更新），新 Token 仅显示一次。</p>', async () => {
      const res = await api(hookPath(roomId, id), 'PATCH', { rotate: true });
      await loadCurrent();
      render();
      if (res?.token) setTimeout(() => openToken(openModal, res, 'Token 已轮换（仅显示一次）'), 60);
    }, '确认轮换');
  }

  async function sendTest(roomId, item, { api, toast, loadCurrent, render }) {
    const res = await api(`${hookPath(roomId, item.id)}/test`, 'POST', {});
    toast(res?.mode === 'event' ? '已发送测试事件，等待 Bot 处理' : '已发送测试通知到本群');
    await loadCurrent();
    return render();
  }

  async function toggle(roomId, item, { api, toast, loadCurrent, render }) {
    await api(hookPath(roomId, item.id), 'PATCH', { enabled: !item.enabled });
    toast(item.enabled ? 'Webhook 已停用' : 'Webhook 已启用');
    await loadCurrent();
    return render();
  }

  function remove(roomId, { id, name }, { openModal, api, toast, loadCurrent }) {
    openModal('删除入站 Webhook', name, '<p>删除后该外部推送地址和独立 Token 将立即失效，中枢未补推的离线队列也将一并清理。</p>', async () => {
      await api(hookPath(roomId, id), 'DELETE', {});
      toast('已删除 Webhook');
      await loadCurrent();
    }, '确认删除');
  }

  async function copyUrl({ url, path }, { toast }) {
    const fullUrl = url || (path ? `${location.origin}${path}` : '');
    if (!fullUrl) return;
    try { await navigator.clipboard.writeText(fullUrl); toast('已复制钩子地址'); }
    catch { toast(fullUrl); }
  }

  function forHook(handle) {
    return ({ room, id }, view) => {
      const roomId = room || view.roomId;
      const item = (view.items || []).find(hook => hook.id === id);
      if (!roomId || !item) return;
      return handle(roomId, item, view);
    };
  }

  const actions = new Map([
    ['add-webhook', ({ room }, view) => openEditor(room || view.roomId, undefined, view)],
    ['edit-webhook', forHook(openEditor)],
    ['rotate-webhook-token', forHook(rotateToken)],
    ['test-webhook', forHook(sendTest)],
    ['webhook-logs', forHook(openLogs)],
    ['toggle-webhook', forHook(toggle)],
    ['copy-webhook-url', copyUrl],
    ['delete-webhook', forHook(remove)],
  ]);

  function cards(roomId, items, { hub = false } = {}) {
    return (items || []).map(item => {
      const url = preferredUrl(item);
      const mode = item.mode === 'event' ? 'AI 事件' : hub ? '通知卡' : '静默通知';
      const owner = !hub && item.bot_id ? ` · ${esc(nameOf(item.bot_id))}` : '';
      const last = !hub && item.last_triggered_at ? ` · 最近 ${esc(formatTime(item.last_triggered_at, true))}` : '';
      const target = `data-room="${esc(roomId)}" data-id="${esc(item.id)}"`;
      const copyLabel = hub ? '复制' : item.hub_url ? '复制短链' : '复制地址';
      const controls = hub ? '' : `
          <button type="button" class="text-button" data-action="webhook-logs" ${target}>记录</button>
          <button type="button" class="text-button" data-action="edit-webhook" ${target}>编辑</button>
          <button type="button" class="text-button" data-action="rotate-webhook-token" ${target}>换 Token</button>
          <button type="button" class="text-button" data-action="toggle-webhook" ${target}>${item.enabled ? '停用' : '启用'}</button>`;
      return `<div class="wakeup-row webhook-card">
        <div class="wakeup-copy">
          <strong>${esc(item.name)} <span class="settings-pill">${mode}</span></strong>
          <small>${item.enabled ? '已启用' : '已停用'}${owner} · 触发 ${item.trigger_count || 0} 次${last}</small>
          ${url ? `<code class="webhook-card-url">${esc(url)}</code>` : ''}
        </div>
        <div class="webhook-card-actions">
          <button type="button" class="text-button" data-action="copy-webhook-url" data-url="${esc(url)}" data-path="${esc(item.short_path || item.ingest_path)}">${copyLabel}</button>
          <button type="button" class="text-button" data-action="test-webhook" ${target}>测试</button>${controls}
          <button type="button" class="text-button danger-text" data-action="delete-webhook" ${target}>删除</button>
        </div>
      </div>`;
    }).join('');
  }

  return { action: name => actions.get(name), cards };
};
