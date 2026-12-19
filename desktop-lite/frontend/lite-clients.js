(() => {
  'use strict';

  const scope = window.SummonLiteScope;
  const running = new Set(['checking', 'downloading', 'verifying', 'confirming', 'installing']);
  const label = value => value?.version && value.buildNumber ? `v${value.version}（${value.buildNumber}）` : '版本信息不可用';
  let state = { current: window.SummonLite, phase: 'idle' };
  let timer, busy = false, lock = null, error = '';

  function blockEditing(message) {
    if (!lock) {
      scope.setInstalling(true);
      lock = document.createElement('dialog');
      lock.className = 'lite-update-lock';
      lock.setAttribute('aria-label', '更新本机 Lite');
      lock.innerHTML = '<strong>更新本机 Summon Bot Lite</strong><p role="status"></p>';
      lock.addEventListener('cancel', event => event.preventDefault());
      document.body.appendChild(lock);
      lock.showModal();
    }
    lock.querySelector('p').textContent = message;
  }

  function unlock() {
    if (!lock) return;
    lock.close();
    lock.remove();
    lock = null;
    scope.setInstalling(false);
  }

  function draw() {
    const host = document.getElementById('client-release-content');
    if (!host) return;
    if (!host.querySelector('.lite-update-card')) {
      host.innerHTML = `<section class="client-update-card lite-update-card" aria-label="本机 Lite 更新">
        <div>
          <strong></strong>
          <p>只更新这台电脑的 Lite，工作电脑和完整版保持不变。</p>
          <p data-result role="status" aria-live="polite"></p>
          <progress aria-label="安装包下载进度" hidden></progress>
          <p role="alert" hidden></p>
        </div>
        <div class="client-update-actions"><button type="button" class="primary-button small-button"></button></div>
      </section>`;
      host.querySelector('button').addEventListener('click', () => void run(host.querySelector('button').dataset.operation));
    }
    const { current, target, phase, received = 0, size = 0, message } = state;
    const next = label(target);
    const percent = size ? Math.floor(received / size * 100) : 0;
    const copy = {
      idle: '从 GitHub 检查正式版本。', checking: '正在检查更新…', latest: '已是最新版本。',
      available: `发现新版本 ${next} · ${(size / 1048576).toFixed(1)} MB`,
      downloading: `正在下载 ${next} · ${percent}%`, verifying: '正在校验安装包…',
      ready: `${next} 已通过校验，可以安装。`, confirming: `等待确认安装 ${next}…`, installing: `正在准备安装 ${next}…`,
      installed: `已成功更新到 ${label(current)}。`, failed: '',
    };
    const actions = {
      available: ['download', '下载更新'], ready: ['install', '安装并重启…'], failed: ['check', '重试'],
      checking: ['', '检查中…'], downloading: ['', '下载中…'], verifying: ['', '校验中…'],
      confirming: ['', '待确认'], installing: ['', '准备中…'],
    };
    const [operation, title] = actions[phase] || ['check', '检查更新'];
    host.querySelector('strong').textContent = 'Summon Bot Lite ' + label(current);
    const result = host.querySelector('[data-result]');
    if (result.textContent !== copy[phase]) result.textContent = copy[phase] || '';
    const alert = host.querySelector('[role=alert]');
    alert.textContent = error || message || '';
    alert.hidden = !alert.textContent;
    const progress = host.querySelector('progress');
    progress.hidden = phase !== 'downloading';
    progress.max = size || 1;
    progress.value = received;
    const button = host.querySelector('button');
    button.textContent = title;
    button.dataset.operation = operation;
    button.disabled = busy || !operation || !current;
  }

  async function request(operation) {
    const response = await fetch('/lite/update/' + operation, {
      method: 'POST', headers: { 'X-Summon-Lite-Update': '1' },
      credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    });
    if (!response.ok) throw Object.assign(new Error(), { rejected: true });
    return response.json();
  }

  async function run(operation = 'state') {
    if (busy || !operation || scope.isFreezing()) return;
    clearTimeout(timer);
    busy = true;
    error = '';
    draw();
    let submitted = false;
    try {
      if (operation === 'install') {
        blockEditing('正在保存草稿、附件和回复目标…');
        try { await window.SummonLiteCommitSession(); }
        catch (reason) {
          error = reason.message || '草稿保存失败，请稍后重试。';
          unlock();
          return;
        }
        blockEditing('请在系统对话框中确认目标版本。取消后可继续编辑。');
      }
      submitted = true;
      state = await request(operation);
      if (state.phase === 'confirming') blockEditing('请在系统对话框中确认安装 ' + label(state.target) + '。取消后可继续编辑。');
      else if (state.phase === 'installing') blockEditing('正在复核正式发行并准备重启，请稍候…');
      else unlock();
    } catch (reason) {
      error = '暂时无法读取本机更新状态，请重试。';
      if (lock && submitted && !reason.rejected) blockEditing('正在重新确认本机安装状态…');
      else unlock();
    } finally {
      busy = false;
      draw();
      if (lock || (running.has(state.phase) && document.querySelector('#modal[open] #client-release-content'))) {
        timer = setTimeout(() => void run(), error ? 2000 : 600);
      }
    }
  }

  function mount() {
    draw();
    void run();
  }
  const open = () => window.SummonOpenSettings('updates');
  window.SummonClients = Object.freeze({ open, mount, check: open, install: open, getDesktopUpdate: () => null });
  // A node switch reloads this document, but the native task belongs to the process.
  void run();
})();
