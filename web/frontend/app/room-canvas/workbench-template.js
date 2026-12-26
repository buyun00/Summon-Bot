// Built-in starter Workbench canvas (single self-contained HTML powered by window.SummonCanvas).
export const DEFAULT_WORKBENCH_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>群工作台</title>
<style>
  :root {
    --bg: #f8f6f1; --surface: #ffffff; --ink: #1f1d1a; --muted: #6f6a61;
    --line: rgba(31,29,26,.1); --accent: #556b2f; --soft: rgba(31,29,26,.04);
  }
  html.dark {
    --bg: #0f1116; --surface: #171a22; --ink: #eef1f7; --muted: #98a1b2;
    --line: rgba(255,255,255,.1); --accent: #8fb869; --soft: rgba(255,255,255,.05);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 20px 24px 36px; background: var(--bg); color: var(--ink);
    font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  .wrap { max-width: 1080px; margin: 0 auto; display: grid; gap: 16px; }
  .head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .head h1 { margin: 0; font-size: 20px; font-weight: 650; }
  .head small { color: var(--muted); }
  .grid { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(260px, 1fr); gap: 16px; align-items: start; }
  @media (max-width: 760px) { .grid { grid-template-columns: 1fr; } }
  .card {
    background: var(--surface); border: 1px solid var(--line); border-radius: 14px;
    padding: 15px 16px; display: grid; gap: 10px;
  }
  .card h2 { margin: 0; font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); font-weight: 650; }
  .item {
    padding: 10px 12px; border-radius: 10px; background: var(--soft);
    display: grid; gap: 4px;
  }
  .item strong { font-size: 14px; font-weight: 600; }
  .item p { margin: 0; color: var(--muted); font-size: 13px; white-space: pre-wrap; }
  .badge {
    display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px;
    font-size: 11px; background: var(--line); color: var(--ink); width: fit-content;
  }
  .badge.warn { background: rgba(217, 119, 6, .16); color: #b45309; }
  html.dark .badge.warn { color: #fbbf24; }
  .files { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 10px; }
  .file-tile {
    border: 1px solid var(--line); border-radius: 10px; padding: 8px; background: var(--soft);
    cursor: pointer; text-align: left; color: inherit; font: inherit; display: grid; gap: 6px;
  }
  .file-tile:hover { border-color: var(--accent); }
  .file-tile img { width: 100%; height: 104px; object-fit: cover; border-radius: 7px; background: #0002; }
  .file-name { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .preview-box { border: 1px solid var(--line); border-radius: 10px; padding: 10px; display: grid; gap: 8px; }
  .preview-box img { max-width: 100%; max-height: 360px; object-fit: contain; border-radius: 8px; margin: 0 auto; }
  .preview-box pre { margin: 0; max-height: 260px; overflow: auto; font-size: 12px; white-space: pre-wrap; word-break: break-word; }
  textarea {
    width: 100%; min-height: 76px; resize: vertical; border: 1px solid var(--line); border-radius: 10px;
    padding: 9px 11px; font: inherit; background: var(--bg); color: var(--ink);
  }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  button.btn {
    border: 1px solid var(--line); background: var(--surface); color: var(--ink);
    border-radius: 9px; padding: 6px 12px; font: inherit; font-size: 13px; cursor: pointer;
  }
  button.btn.primary { background: var(--accent); border-color: transparent; color: #fff; }
  button.btn:disabled { opacity: .55; cursor: default; }
  .empty { color: var(--muted); font-size: 13px; }
</style>
</head>
<body>
<div class="wrap">
  <div class="head">
    <h1 id="room-title">群工作台</h1>
    <small id="room-meta">正在读取群状态…</small>
  </div>
  <div id="decisions-card" class="card" hidden>
    <h2>需要你决定</h2>
    <div id="decisions-list" class="wrap" style="gap:8px"></div>
  </div>
  <div class="grid">
    <div class="wrap" style="gap:16px">
      <div class="card">
        <div class="row" style="justify-content:space-between">
          <h2>产物与工作区文件</h2>
          <button type="button" class="btn" id="btn-refresh">刷新</button>
        </div>
        <div id="files-grid" class="files"></div>
        <div id="preview-box" class="preview-box" hidden></div>
      </div>
      <div class="card">
        <h2>最近关键结论</h2>
        <div id="recent-list" class="wrap" style="gap:8px"></div>
      </div>
    </div>
    <div class="wrap" style="gap:16px">
      <div class="card">
        <h2>正在推进</h2>
        <div id="tasks-list" class="wrap" style="gap:8px"></div>
      </div>
      <div class="card">
        <h2>批注与临时备忘</h2>
        <div id="notes-list" class="wrap" style="gap:6px"></div>
        <textarea id="note-input" placeholder="记一条审稿批注或修改要求…"></textarea>
        <div class="row">
          <button type="button" class="btn" id="btn-save-note">保存批注</button>
          <button type="button" class="btn primary" id="btn-send-notes">按批注让团队修改</button>
        </div>
        <small id="note-status" style="color:var(--muted)"></small>
      </div>
    </div>
  </div>
</div>
<script>
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[c]);
  const blobUrls = [];
  let notes = [];
  let notesLoaded = false;
  let notesError = '';

  function clearBlobs() { while (blobUrls.length) URL.revokeObjectURL(blobUrls.pop()); }

  function isTextPreviewable(mimeType, name) {
    const mime = String(mimeType || '').toLowerCase();
    if (mime.startsWith('text/') || mime.includes('json') || mime.includes('xml') || mime.includes('yaml') || mime.includes('javascript')) return true;
    const ext = String(name || '').toLowerCase().split('.').pop() || '';
    return ['md', 'txt', 'json', 'csv', 'tsv', 'log', 'yaml', 'yml', 'toml', 'ini', 'xml', 'svg', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'html', 'htm', 'py', 'rs', 'go', 'java', 'kt', 'swift', 'c', 'cpp', 'h', 'hpp', 'cs', 'sh', 'ps1', 'sql'].includes(ext);
  }

  function isImagePreviewable(mimeType, name) {
    const mime = String(mimeType || '').toLowerCase();
    if (mime.startsWith('image/')) return true;
    const ext = String(name || '').toLowerCase().split('.').pop() || '';
    return ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext);
  }

  function formatBytes(n) {
    const size = Number(n || 0);
    if (size < 1024) return size + ' B';
    if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
    return (size / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function renderNotes() {
    const host = $('notes-list');
    if (notesError) {
      host.innerHTML = '<div class="empty">批注读取失败：' + esc(notesError) + '（已暂停写入以保护原文件，请点刷新重试）</div>';
      return;
    }
    if (!notes.length) { host.innerHTML = '<div class="empty">还没有保存批注。</div>'; return; }
    host.innerHTML = notes.map((n, idx) =>
      '<div class="item"><p>' + esc(n.text) + '</p><small style="color:var(--muted)">' + esc(n.at || '') +
      ' · <a href="#" data-del="' + idx + '" style="color:inherit">删除</a></small></div>'
    ).join('');
  }

  async function loadNotes() {
    try {
      const data = await window.SummonCanvas.readData('notes.json');
      notes = Array.isArray(data?.items) ? data.items : [];
      notesLoaded = true;
      notesError = '';
    } catch (err) {
      notesLoaded = false;
      notesError = err?.message || '无法读取 canvas/data/notes.json';
      $('note-status').textContent = '读取失败：' + notesError;
    }
    renderNotes();
  }

  async function previewFile(target, name) {
    const box = $('preview-box');
    box.hidden = false;
    box.innerHTML = '<div class="empty">正在读取 ' + esc(name || target.path || '') + '…</div>';
    clearBlobs();
    try {
      const file = target.kind === 'file'
        ? await window.SummonCanvas.readFile({ kind: 'file', id: target.id, revision: target.revision })
        : await window.SummonCanvas.readFile(target.ws || 'room', target.path || '');
      const label = name || target.path || target.id || '文件';
      if (file?.blob && isImagePreviewable(file.mimeType, label)) {
        const url = URL.createObjectURL(file.blob);
        blobUrls.push(url);
        box.innerHTML = '<div class="row" style="justify-content:space-between"><strong>' + esc(label) + '</strong><small style="color:var(--muted)">' + esc(formatBytes(file.size)) + '</small></div><img src="' + url + '" alt="">';
      } else if (file?.blob && isTextPreviewable(file.mimeType, label)) {
        const text = await file.blob.text();
        const truncated = text.length > 12000;
        box.innerHTML = '<div class="row" style="justify-content:space-between"><strong>' + esc(label) + '</strong><small style="color:var(--muted)">' + esc(formatBytes(file.size)) + (truncated ? ' · 预览前 12000 字' : '') + '</small></div><pre>' + esc(text.slice(0, 12000)) + '</pre>';
      } else {
        box.innerHTML = '<div class="row" style="justify-content:space-between"><strong>' + esc(label) + '</strong><small style="color:var(--muted)">' + esc(file?.mimeType || 'binary') + ' · ' + esc(formatBytes(file?.size)) + '</small></div><div class="empty">该文件为二进制格式，暂不支持直接文本预览。</div>';
      }
    } catch (err) {
      box.innerHTML = '<div class="empty">读取失败：' + esc(err?.message || '未知错误') + '</div>';
    }
  }

  async function renderAll() {
    const snap = await window.SummonCanvas.getRoomState();
    $('room-title').textContent = (snap.room?.name || '群聊') + ' · 工作台';
    const memberCount = (snap.members || []).length;
    const activeCount = (snap.tasks || []).filter(t => ['active', 'waiting'].includes(t.status)).length;
    $('room-meta').textContent = memberCount + ' 位伙伴 · ' + (activeCount ? activeCount + ' 项进行中' : '当前空闲');

    const decisions = [];
    for (const p of (snap.openPrompts || [])) {
      decisions.push({ title: p.title || '待回复问题', detail: p.text || '', tone: 'warn' });
    }
    for (const t of (snap.tasks || [])) {
      if (t.gate?.locked) decisions.push({ title: '阶段门禁 · ' + t.title, detail: t.gate.reason || '等待你确认放行下一阶段', tone: 'warn' });
    }
    $('decisions-card').hidden = !decisions.length;
    $('decisions-list').innerHTML = decisions.map(d =>
      '<div class="item"><span class="badge warn">待决定</span><strong>' + esc(d.title) + '</strong><p>' + esc(d.detail) + '</p></div>'
    ).join('');

    const tasks = (snap.tasks || []).filter(t => ['active', 'waiting'].includes(t.status));
    $('tasks-list').innerHTML = tasks.length
      ? tasks.map(t => '<div class="item"><span class="badge">' + esc(t.status) + '</span><strong>' + esc(t.title) + '</strong>' +
          (t.live_summary || t.waiting_reason ? '<p>' + esc(t.live_summary || t.waiting_reason) + '</p>' : '') + '</div>').join('')
      : '<div class="empty">当前没有进行中的任务。直接用下方输入框交代即可。</div>';

    const allRecent = snap.recentMessages || [];
    const supersededIds = new Set(allRecent.map(m => m?.supersedes).filter(Boolean));
    const botMsgs = allRecent
      .filter(m => m && m.senderId !== 'user' && !m.compact && !supersededIds.has(m.id) && m.content)
      .slice(-4)
      .reverse();
    $('recent-list').innerHTML = botMsgs.length
      ? botMsgs.map(m => '<div class="item"><strong>' + esc(m.senderName || m.senderId) + '</strong><p>' + esc(String(m.content).slice(0, 320)) + '</p></div>').join('')
      : '<div class="empty">暂无近期有效结论。</div>';

    let artifactItems = [];
    try {
      const listing = await window.SummonCanvas.listFiles('room', 'artifacts');
      artifactItems = (listing?.items || listing?.entries || [])
        .filter(e => e && (e.kind ? e.kind !== 'directory' : e.type !== 'directory'))
        .slice(0, 12)
        .map(f => ({ kind: 'workspace', ws: 'room', path: f.path || ('artifacts/' + f.name), name: f.name || f.path }));
    } catch {}
    if (!artifactItems.length && Array.isArray(snap.files) && snap.files.length) {
      artifactItems = snap.files.slice(0, 12).map(f => ({ kind: 'file', id: f.id, revision: f.revision, name: f.path || f.name || f.id }));
    }
    const filesHost = $('files-grid');
    if (!artifactItems.length) {
      filesHost.innerHTML = '<div class="empty">房间工作区 artifacts/ 与群文件暂无条目。你可以点顶栏「改页面」让 AI 把这里改造成任意定制工具。</div>';
    } else {
      filesHost.innerHTML = artifactItems.map((f, idx) =>
        '<button type="button" class="file-tile" data-idx="' + idx + '"><div class="file-name">' + esc(f.name) + '</div></button>'
      ).join('');
      for (const btn of filesHost.querySelectorAll('.file-tile')) {
        const item = artifactItems[Number(btn.dataset.idx)];
        btn.addEventListener('click', () => { void previewFile(item, item.name); });
      }
    }
  }

  $('notes-list').addEventListener('click', async e => {
    const a = e.target.closest('a[data-del]');
    if (!a) return;
    e.preventDefault();
    if (!notesLoaded) { $('note-status').textContent = '请先刷新成功读取原批注后再删除'; return; }
    const idx = Number(a.dataset.del);
    const nextNotes = notes.filter((_, i) => i !== idx);
    $('note-status').textContent = '正在更新…';
    try {
      await window.SummonCanvas.writeData('notes.json', { items: nextNotes });
      notes = nextNotes;
      $('note-status').textContent = '已更新 canvas/data/notes.json';
      renderNotes();
    } catch (err) {
      $('note-status').textContent = '删除失败：' + (err?.message || '写入异常');
    }
  });

  $('btn-save-note').addEventListener('click', async () => {
    const txt = $('note-input').value.trim();
    if (!txt) return;
    if (!notesLoaded) { $('note-status').textContent = '原批注未成功读取，已阻止覆盖；请先点刷新重试'; return; }
    $('note-status').textContent = '正在保存…';
    const nextNotes = [...notes, { text: txt, at: new Date().toLocaleTimeString() }];
    try {
      await window.SummonCanvas.writeData('notes.json', { items: nextNotes });
      notes = nextNotes;
      $('note-input').value = '';
      $('note-status').textContent = '已保存到 canvas/data/notes.json（AI 可直接读取）';
      renderNotes();
    } catch (err) {
      $('note-status').textContent = '保存失败：' + (err?.message || '写入异常');
    }
  });

  $('btn-send-notes').addEventListener('click', async () => {
    const extra = $('note-input').value.trim();
    let savedToFile = notesLoaded && notes.length > 0;
    if (extra && notesLoaded) {
      const nextNotes = [...notes, { text: extra, at: new Date().toLocaleTimeString() }];
      try {
        await window.SummonCanvas.writeData('notes.json', { items: nextNotes });
        notes = nextNotes;
        $('note-input').value = '';
        renderNotes();
        savedToFile = true;
      } catch (err) {
        $('note-status').textContent = '保存新批注失败，未发送：' + (err?.message || '写入异常');
        return;
      }
    }
    const lines = notes.map((n, i) => (i + 1) + '. ' + n.text);
    if (extra && !notesLoaded) lines.push((lines.length + 1) + '. ' + extra);
    if (!lines.length) { $('note-status').textContent = '请先写一条批注或修改要求'; return; }
    $('note-status').textContent = '请在顶部确认发送给团队…';
    const header = savedToFile
      ? '请按以下工作台批注修改（详情已存于 canvas/data/notes.json）：'
      : '请按以下工作台返修要求修改：';
    try {
      await window.SummonCanvas.sendToBot({
        text: header + '\\n' + lines.join('\\n'),
      });
      if (!notesLoaded) $('note-input').value = '';
      $('note-status').textContent = '已定向发送给负责伙伴';
    } catch (err) {
      $('note-status').textContent = '未发送：' + (err?.message || '已取消');
    }
  });

  $('btn-refresh').addEventListener('click', () => { void renderAll(); void loadNotes(); });
  window.SummonCanvas.onRoomChange(ev => { if (ev?.type !== 'theme.changed') void renderAll(); });
  void renderAll();
  void loadNotes();
})();
</script>
</body>
</html>`;
