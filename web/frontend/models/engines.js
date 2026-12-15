import { sortEngineList } from './quota.js';
import { ACP_PRESETS, view } from './state.js';

function renderWorkEnginesSection(data, esc, icon) {
  const rows = renderEngineRows(esc);

  const discovered = Array.isArray(view.discoveredTools) ? view.discoveredTools : [];
  const knownEntries = Object.entries(view.knownTools || {}).filter(([, v]) => typeof v === 'string' && !v.startsWith('missing'));
  const discoveredStrip = (discovered.length || knownEntries.length) ? `<div class="models-discovered-strip">
      ${discovered.length ? `<div class="models-discovered-row"><small>本机轻感知入口（待按需确认）：</small><div class="models-badge-group">${discovered.slice(0, 12).map(t => `<span class="models-badge" title="${esc(t.path || t.note || '')}">${esc(t.name)}</span>`).join('')}</div></div>` : ''}
      ${knownEntries.length ? `<div class="models-discovered-row"><small>已记住本机 CLI：</small><div class="models-badge-group">${knownEntries.slice(0, 16).map(([k, v]) => `<span class="models-badge is-ok" title="${esc(v)}">${esc(k)}</span>`).join('')}</div></div>` : ''}
    </div>` : '';

  const exp = view.hostExperience || { content: '', updated_at: null, loaded: false };
  const expMeta = exp.loaded
    ? (exp.updated_at ? `最近更新：${new Date(exp.updated_at).toLocaleString('zh-CN')}` : '尚未记录（对话中随口表达习惯或踩坑后会自动沉淀，也可在此直接编辑）')
    : '正在读取…';
  const experienceBlock = `<div class="models-experience-card">
      <div class="models-section-heading">
        <div>
          <h3>跨项目全局活经验（host-experience.md）</h3>
          <p class="models-section-desc">记录跨项目的工具取向、资源原则与宿主机通用避坑——Bot 与所有工作工具共同直读（单项目基线与避坑请在对应群详情的「项目活规矩」查看与编辑）。随时可手改，后台反思不会覆盖你的最新手改。</p>
        </div>
      </div>
      <form id="host-experience-form" class="settings-host-profile-form">
        <textarea name="content" rows="5" maxlength="6000" placeholder="例如：&#10;## 用户取向与资源原则&#10;- [work-engine-policy] Codex 优先承担写代码与深排障；AGY 省着用，侧重多模态与前端视觉&#10;&#10;## 工具实操与避坑经验&#10;- [powershell-syntax] Windows PowerShell 5.1 用分号不认 &&" ${!exp.loaded || view.savingExperience ? 'disabled' : ''}>${esc(view.hostExperienceDraft !== undefined && view.hostExperienceDraft !== null ? view.hostExperienceDraft : (exp.content || ''))}</textarea>
        <div class="settings-host-profile-foot">
          <span class="settings-host-profile-meta">${esc(expMeta)}</span>
          <button type="submit" class="primary-button small-button" ${!exp.loaded || view.savingExperience ? 'disabled' : ''}>${view.savingExperience ? '保存中…' : '保存全局经验'}</button>
        </div>
      </form>
    </div>`;

  const acp = view.acpEditor;
  const acpPanel = renderAcpForm(acp, esc);

  return `<section class="models-section-card is-engines">
      <div class="models-section-head">
        <div class="models-section-head-main">
          <div class="models-section-title-row">
            <span class="model-source-dot executor"></span>
            <h2>本机工具与活习惯</h2>
            <span class="models-scope-pill executor">全工具平权 · 实时体力 · 人话偏好</span>
          </div>
          <p class="models-section-desc">所有已启用的本机工具平等协作（不设固定主引擎），Summon 根据实时余量、能力与下方活习惯自然选工具与续接会话。</p>
        </div>
        <div class="models-section-head-actions">
          <button type="button" class="secondary-button small-button" data-action="${acp ? 'models-acp-close' : 'models-acp-open'}" ${view.busy ? 'disabled' : ''}>${icon('plus', 13)} 添加 ACP 工具</button>
          <button type="button" class="secondary-button small-button" data-action="models-refresh-engines" ${view.busy || view.refreshingEngines ? 'disabled' : ''}>${icon('refresh', 13)} ${view.refreshingEngines ? '检测中…' : '重新检测'}</button>
        </div>
      </div>
      ${acpPanel}
      <div class="models-engine-list">${rows}</div>
      ${discoveredStrip}
      ${experienceBlock}
    </section>`;
}

function renderEngineRows(esc) {
  const engines = sortEngineList(view.engines || []);
  const rows = engines.length ? engines.map(eng => {
    const isToggling = view.togglingEngineId === eng.id;
    const badges = [];
    if (eng.protocol === 'acp') badges.push('<span class="models-badge is-acp">ACP</span>');
    if (eng.available) {
      const staminaBadge = eng.stamina?.text && eng.stamina.text !== 'ready'
        ? eng.stamina.text.replace(/^ready\s*·\s*/, '')
        : '已就绪';
      badges.push(`<span class="models-badge is-ok">${esc(staminaBadge)}</span>`);
    } else if (!eng.enabled) {
      badges.push('<span class="models-badge">已停用</span>');
    } else if (eng.runtime_error) {
      badges.push('<span class="models-badge is-warn">需重新认证</span>');
    } else {
      badges.push('<span class="models-badge">未检测到 CLI</span>');
    }
    const metaParts = [];
    if (eng.summary) metaParts.push(eng.summary);
    if (eng.command) {
      const cliDisplay = eng.protocol === 'acp' && eng.args?.length ? `${eng.command} ${eng.args.join(' ')}` : eng.command;
      metaParts.push(`CLI: ${cliDisplay}${eng.installed ? '（已安装）' : '（未检测到）'}`);
    }
    if (eng.env_slots?.length) metaParts.push(`可选凭据: ${eng.env_slots.join(', ')}`);
    const envAttr = eng.env_slots?.length ? `data-env-names="${esc(eng.env_slots.join(','))}"` : '';
    return `<div class="models-engine-item ${!eng.enabled ? 'is-disabled' : ''}">
        <span class="models-provider-monogram executor">${globalThis.SummonModelIcons.svg({ role: 'executor', id: eng.id, kind: eng.id }, 20)}</span>
        <div class="models-engine-copy">
          <div class="models-engine-name-row">
            <strong>${esc(eng.name)}</strong>
            <span class="models-badge-group">${badges.join('')}</span>
          </div>
          <small>${esc(metaParts.join(' · '))}</small>
          ${eng.runtime_error ? `<p class="models-engine-fault">${esc(eng.runtime_error)}</p>` : ''}
        </div>
        <div class="models-engine-actions">
          <button type="button" class="${eng.enabled ? 'secondary-button' : 'primary-button'} small-button" data-action="models-engine-toggle" data-id="${esc(eng.id)}" data-enabled="${eng.enabled ? '0' : '1'}" ${isToggling || view.busy ? 'disabled' : ''}>${isToggling ? '处理中…' : eng.enabled ? '停用' : '启用'}</button>
          ${eng.env_slots?.length ? `<button type="button" class="secondary-button small-button" data-action="open-secret-input" data-secret-tab="env" ${envAttr}>配置凭据</button>` : ''}
          <button type="button" class="secondary-button small-button" data-action="check-work-engine" data-id="${esc(eng.id)}">自检</button>
          <button type="button" class="secondary-button small-button" data-action="open-engine-files" data-id="${esc(eng.id)}">文件</button>
          ${eng.custom ? `<button type="button" class="text-button models-remove" data-action="models-engine-remove" data-id="${esc(eng.id)}" ${isToggling || view.busy ? 'disabled' : ''}>移除</button>` : ''}
        </div>
      </div>`;
  }).join('') : '<p class="models-empty-note">暂未检测到本机工具定义</p>';
  return rows;
}

function renderAcpForm(acp, esc) {
  const acpPanel = acp ? `<div class="models-chat-panel models-acp-panel">
      <div class="models-preset-bar">
        <span>快速模板：</span>
        ${ACP_PRESETS.map(p => `<button type="button" class="models-preset-chip ${acp._preset === p.id ? 'is-active' : ''}" data-action="models-acp-preset" data-preset="${esc(p.id)}">${esc(p.id === 'custom' ? '自定义' : p.name.replace(/\s*\(ACP\)$/, ''))}</button>`).join('')}
      </div>
      <form id="acp-engine-form" class="models-compact-form">
        <div class="models-form-grid">
          <label class="models-field"><span>显示名称</span><input name="name" value="${esc(acp.name)}" required placeholder="例如 Gemini CLI (ACP)"></label>
          <label class="models-field"><span>工具 ID（可选，自动生成）</span><input name="id" value="${esc(acp.id)}" placeholder="例如 gemini"></label>
        </div>
        <div class="models-form-grid">
          <label class="models-field"><span>可执行命令</span><input name="command" value="${esc(acp.command)}" required placeholder="例如 gemini / goose / 绝对路径"></label>
          <label class="models-field"><span>ACP 启动参数（空格分隔）</span><input name="args" value="${esc(acp.args)}" placeholder="例如 acp 或 --acp"></label>
        </div>
        <div class="models-form-grid">
          <label class="models-field"><span>可选凭据环境变量（逗号分隔）</span><input name="env_slots" value="${esc(acp.env_slots)}" placeholder="例如 GEMINI_API_KEY"></label>
          <label class="models-field"><span>简介（可选）</span><input name="summary" value="${esc(acp.summary)}" placeholder="支持 ACP 标准协议的编码 Agent"></label>
        </div>
        <div class="models-form-actions">
          <button type="submit" class="primary-button small-button" ${view.busy ? 'disabled' : ''}>${view.busy ? '保存中…' : '保存 ACP 工具'}</button>
          <button type="button" class="text-button" data-action="models-acp-close" ${view.busy ? 'disabled' : ''}>取消</button>
        </div>
      </form>
    </div>` : '';
  return acpPanel;
}

export { renderWorkEnginesSection };
