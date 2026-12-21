import { avatar } from './avatars.js';
import { readList } from './client.js';
import { api, openModal, refresh, render, toast } from './commands.js';
import { defaultGroupRoom } from './conversation-list.js';
import { $, esc } from './dom.js';
import { field, selectField } from './modals.js';
import { selectRoom } from './navigation.js';
import { applyRoomWorkState } from './room-data.js';
import { homeOrg, saveHomeOrg, setPinEntryLocal } from './session.js';
import {
  BOT_MAINTENANCE_ROOM_ID, SUMMON_HUB_ROOM_ID, botById, isArchivedRoom, isBuiltinGroupBot,
  isFocusRoom, isShelvedRoom, isSummonHubRoom, roomById, roomInitiativePolicy, roomPath,
  roomPresentation, roomShelfPolicy, state, ui,
} from './state.js';
import { LIVE_EXEC_STATUSES, currentRoomWorkState } from './work-state.js';

function memberChoices(selected = [], { excludeBuiltin = false, legend = 'Bot 成员' } = {}) {
  const list = excludeBuiltin ? state.bots.filter(bot => !isBuiltinGroupBot(bot)) : state.bots;
  if (!list.length) return '';
  return `<fieldset class="form-field member-options"><legend>${esc(legend)}</legend>${list.map(bot => {
    const roleTag = bot.role_id === 'group-lead' ? '主控' : bot.role_id === 'eggbot' ? '团队孵化' : '';
    return `<label class="member-choice">${avatar(bot.id,32)}
    <span>${esc(bot.name)}${roleTag ? ` <em class="member-role-badge">${esc(roleTag)}</em>` : ''}</span><input type="checkbox" name="members" value="${esc(bot.id)}" ${selected.includes(bot.id) ? 'checked' : ''}></label>`;
  }).join('')}</fieldset>`;
}

async function roomWorkspacesSection(room) {
  const defaultBlock = room.room_workspace?.path
    ? `<div class="form-field"><span>群默认工作区（自动分配）</span><div class="subtle" style="font-size:var(--text-caption);word-break:break-all;padding:6px 10px;border:1px solid var(--line);border-radius:8px">${esc(room.room_workspace.path)}</div><small class="subtle">存放本群 Summon 协作文档（docs/）、参考资料（refs/）与临时产物（artifacts/），自动向 Pi 与所有工作引擎挂载开放。</small></div>`
    : '';
  if (room.mode !== 'group') return { html: defaultBlock, hasAttached: false, currentIds: [] };
  const currentIds = (Array.isArray(room.attached_workspaces) ? room.attached_workspaces : []).map(w => w?.id).filter(Boolean);
  const all = await readList('/api/workspaces');
  const choices = all.filter(item => item.write !== false || currentIds.includes(item.id));
  const attachedHtml = choices.length
    ? `<fieldset class="form-field member-options"><legend>附属项目工作区（代码/工程目录，可多选）</legend>${choices.map(item => `<label class="member-choice">
      <span style="min-width:0;flex:1"><strong>${esc(item.name)}</strong><br><small class="subtle" style="word-break:break-all">${esc(item.path)}</small></span>
      <input type="checkbox" name="attached_workspaces" value="${esc(item.id)}" ${currentIds.includes(item.id) ? 'checked' : ''}></label>`).join('')}
      <small class="subtle">附属工作区仅存放干净的项目源码与工程资产，与群默认工作区同时挂载并开放给 Pi 与工作引擎。</small></fieldset>`
    : `<div class="form-field"><span>附属项目工作区</span><small class="subtle">暂无可选宿主机目录，可先在「设置 → 工作区」添加项目目录。</small></div>`;
  return { html: defaultBlock + attachedHtml, hasAttached: choices.length > 0 || currentIds.length > 0, currentIds };
}

export async function openRoomEdit() {
  const room = roomById(ui.roomId);
  if (!room || isArchivedRoom(room)) return;
  const old = room.members.filter(id => id !== 'user');
  const wsSection = await roomWorkspacesSection(room);
  const currentPolicy = roomInitiativePolicy(room);
  const currentPres = roomPresentation(room);
  const policyField = selectField('主动探索与提醒策略', 'initiative_policy', [
    { value: 'important_only', label: '重要变化（默认 · 按需探索，仅提示重要变化）' },
    { value: 'ambient', label: '自然间隙（按需探索，在自然间隙提示）' },
    { value: 'off', label: '关闭探索（关闭隐式探索与提醒，保留显式任务与定时职责）' },
  ], currentPolicy, '控制是否探索及何时主动提醒；不会自动授予执行权限。');
  const presField = selectField('界面展示方式', 'room_presentation', [
    { value: 'work', label: '工作模式（保留任务栏，只引入当前问题需要的材料）' },
    { value: 'companion', label: '随身陪伴（可带入获准近况，折叠任务栏，保留确认与撤销入口）' },
  ], currentPres, '仅控制界面展示与近况带入，切换展示方式不会打开已关闭的探索。');
  const canEditShelfPolicy = room.mode === 'group' && !isSummonHubRoom(room) && room.id !== BOT_MAINTENANCE_ROOM_ID && !isFocusRoom(room);
  const currentShelfPolicy = roomShelfPolicy(room);
  const shelfPolicyField = canEditShelfPolicy ? selectField('侧栏收纳策略', 'shelf_policy', [
    { value: 'auto', label: '自动收纳（长期无新动态自动热收纳进群助手）' },
    { value: 'pinned', label: '置顶常驻（固定在侧栏顶部，永不自动收纳）' },
    { value: 'quiet_background', label: '后台静默（保留在群助手静默收 Webhook，不顶回主侧栏）' },
  ], currentShelfPolicy, '热收纳仅移出主侧栏，不锁死聊天也不中断 Webhook 与定时提醒。') : '';
  openModal('编辑会话', '', field('会话名称', 'title', room.name, { placeholder:'留空保留原名称' }) + wsSection.html + policyField + presField + shelfPolicyField + memberChoices(old), async data => {
    const selected = data.getAll('members'), previous = old.filter(id => botById(id)), title = data.get('title').trim();
    const nextPolicy = String(data.get('initiative_policy') || currentPolicy);
    const nextPres = String(data.get('room_presentation') || currentPres);
    const nextShelfPolicy = canEditShelfPolicy ? String(data.get('shelf_policy') || currentShelfPolicy) : currentShelfPolicy;
    const nextAttached = data.getAll('attached_workspaces').filter(Boolean);
    const attachedChanged = wsSection.hasAttached && (
      nextAttached.length !== wsSection.currentIds.length ||
      nextAttached.some((id, idx) => id !== wsSection.currentIds[idx])
    );
    const updated = await api(roomPath(room.id), 'PATCH', { revision:room.revision, ...(title && title !== room.name ? { title } : {}),
      ...(attachedChanged ? { attached_workspaces: nextAttached } : {}),
      ...(nextPolicy !== currentPolicy ? { initiative_policy: nextPolicy } : {}),
      ...(nextPres !== currentPres ? { room_presentation: nextPres } : {}),
      add_members:selected.filter(id => !old.includes(id)), remove_members:previous.filter(id => !selected.includes(id)) });
    if (canEditShelfPolicy && nextShelfPolicy !== currentShelfPolicy) {
      await api(roomPath(room.id) + '/shelf-policy', 'PATCH', { shelf_policy: nextShelfPolicy, revision: updated?.revision ?? room.revision });
      setPinEntryLocal(`room:${room.id}`, nextShelfPolicy === 'pinned');
    }
  });
}

export function archiveRoom(roomId) {
  const room = roomById(roomId || ui.roomId);
  if (!room?.archivable || isArchivedRoom(room)) return;
  const activeTasks = (room.tasks || []).filter(t => ['active', 'waiting'].includes(t.status)).length;
  const liveSessions = room.id === ui.roomId
    ? (ui.roomExecutions || []).filter(e => LIVE_EXEC_STATUSES.has(e.status)).length
    : 0;
  const warnHtml = (activeTasks || liveSessions)
    ? `<p class="modal-danger-note">注意：当前群内仍有${activeTasks ? ` ${activeTasks} 个未结束任务` : ''}${activeTasks && liveSessions ? '、' : ''}${liveSessions ? ` ${liveSessions} 个运行中会话` : ''}，归档将立即中止这些执行并暂停所有 Bot 自动唤醒。</p>`
    : '';
  openModal(
    '确认停用并封存群聊',
    room.name,
    `${warnHtml}<p>停用封存后该群聊会进入「群助手 · 已停用」，Bot 自动唤醒与 Webhook 立即暂停；历史消息与资料全部保留，随时可移出停用继续聊天。</p>`,
    async () => {
      await api(roomPath(room.id) + '/archive', 'POST', { revision: room.revision });
      const key = `room:${room.id}`;
      if (homeOrg.pinnedKeys.includes(key)) {
        homeOrg.pinnedKeys = homeOrg.pinnedKeys.filter(k => k !== key);
        saveHomeOrg();
      }
      const wasSelected = ui.roomId === room.id;
      await refresh();
      if (wasSelected && !ui.archiveDrawerOpen) {
        const next = defaultGroupRoom();
        ui.detailOpen = false;
        ui.profileBotId = null;
        if (next) await selectRoom(next.id);
        else { ui.roomId = null; ui.creatingRoom = true; render(); }
      }
      toast(`已停用并封存「${room.name}」`);
    },
    '确认停用',
  );
}

export async function restoreRoom(roomId) {
  const room = roomById(roomId || ui.roomId);
  if (!room || !isArchivedRoom(room)) return;
  await api(roomPath(room.id) + '/restore', 'POST', { revision: room.revision });
  await refresh();
  if (!(state.shelvedRooms || []).length && !(state.archivedRooms || []).length) ui.archiveDrawerOpen = false;
  toast(`已将「${room.name}」移出停用`);
  render();
}

export async function promoteRoom(roomId) {
  const room = roomById(roomId || ui.roomId);
  if (!room || !isFocusRoom(room) || isArchivedRoom(room)) return;
  await api(roomPath(room.id) + '/promote', 'POST', { revision: room.revision });
  await refresh();
  toast(`已将「${room.name}」升级为正式群聊`);
  render();
}

export async function shelveRoom(roomId) {
  const room = roomById(roomId || ui.roomId);
  if (!room || isArchivedRoom(room) || isShelvedRoom(room)) return;
  const wasFocus = isFocusRoom(room);
  const wasSelected = ui.roomId === room.id;
  await api(roomPath(room.id) + '/shelve', 'POST', { revision: room.revision });
  await refresh();
  if (wasSelected && !ui.archiveDrawerOpen) {
    ui.detailOpen = false;
    ui.profileBotId = null;
    const target = wasFocus ? (roomById(SUMMON_HUB_ROOM_ID) || defaultGroupRoom()) : defaultGroupRoom();
    if (target) await selectRoom(target.id);
    else render();
  } else {
    render();
  }
  toast(wasFocus ? `已收下「${room.name}」并归入群助手` : `已将「${room.name}」收纳进群助手`);
}

export async function unshelveRoom(roomId) {
  const room = roomById(roomId || ui.roomId);
  if (!room || !isShelvedRoom(room)) return;
  await api(roomPath(room.id) + '/unshelve', 'POST', { revision: room.revision });
  await refresh();
  if (!(state.shelvedRooms || []).length && !(state.archivedRooms || []).length) ui.archiveDrawerOpen = false;
  toast(isFocusRoom(room) ? `已将「${room.name}」拉回主群下拉` : `已将「${room.name}」拉回主列表`);
  render();
}

export async function setRoomShelfPolicy(roomId, policy) {
  const room = roomById(roomId || ui.roomId);
  if (!room || isArchivedRoom(room) || !policy) return;
  await api(roomPath(room.id) + '/shelf-policy', 'PATCH', { shelf_policy: policy, revision: room.revision });
  setPinEntryLocal(`room:${room.id}`, policy === 'pinned');
  await refresh();
  const label = policy === 'pinned' ? '置顶常驻' : policy === 'quiet_background' ? '后台静默并收纳进群助手' : '自动收纳';
  toast(`已将「${room.name}」设为${label}`);
  render();
}

export async function dismissPromoteSuggestion(roomId) {
  const room = roomById(roomId || ui.roomId);
  if (!room) return;
  await api(roomPath(room.id) + '/dismiss-promote', 'POST', {});
  await refresh();
  render();
}

export function stopCurrentRoom() {
  const room = roomById(ui.roomId);
  if (!room) return;
  const ws = currentRoomWorkState(room);
  const wakeupsCount = ws?.active_wakeups?.length || 0;
  const wakeupOption = wakeupsCount
    ? `<label class="modal-check-row"><input type="checkbox" id="stop-room-pause-wakeups" checked /><span>同时关闭 ${wakeupsCount} 条定时提醒</span></label>`
    : '';
  openModal(
    '停止本群全部工作？',
    room.name,
    `<p>将立刻中止运行中的对话和进程，已保存文件不受影响。</p>${wakeupOption}`,
    async () => {
      const pauseWakeups = $('#stop-room-pause-wakeups') ? Boolean($('#stop-room-pause-wakeups').checked) : true;
      delete ui.optimisticRoomWork[room.id];
      ui.openRoomExecution = null;
      ui.workMenuOpen = false;
      const result = await api(roomPath(room.id) + '/stop', 'POST', { pause_wakeups: pauseWakeups });
      if (result?.work_state) {
        applyRoomWorkState(room.id, result.work_state);
      }
      render();
      const pausedCount = result?.paused_wakeups?.length || 0;
      toast(pausedCount ? `已全部停止，并关闭 ${pausedCount} 条定时提醒` : '已全部停止');
    },
    '停止',
  );
}

export function deleteGroup() {
  const room = roomById(ui.roomId);
  if (!room?.deletable) return;
  openModal('删除群聊', room.name, '<p>删除后，所有成员都无法再打开这个群聊；群内已保存的平台文件仍可在“资料”页中只读下载。</p>', async () => {
    await api(roomPath(room.id), 'DELETE', { revision:room.revision });
    ui.detailOpen = false;
  }, '删除群聊');
}
