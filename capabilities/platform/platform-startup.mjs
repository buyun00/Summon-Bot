import { botMaintenanceLeadId, botMaintenanceRoomId, roleIds } from '../bot-management/roles.mjs';
import { botRecords } from '../bot-management/service.mjs';
import { discoverLocalTools } from './local-history-scanner.mjs';
import { conversationRecords, sessionRecords } from './executions.mjs';

export function rebuildKnowledgeIndex(platform) {
  try {
    const catalog = (() => { try { return platform.models?.catalog?.(); } catch { return null; } })();
    const profileConns = platform.capabilityProfile?.refreshConnections?.({ write: false })?.connections || {};
    const searchConnections = (catalog?.connections || [])
      .filter(c => platform.models?.isConfigured?.(c))
      .map(c => {
        const p = profileConns[c.id];
        const webOk = p?.native_tools?.web_search?.status !== 'unsupported';
        const xOk = p?.native_tools?.x_search?.status !== 'unsupported';
        return (webOk || xOk) ? { id: c.id, name: c.name, web_search: webOk, x_search: xOk } : null;
      })
      .filter(Boolean);
    return platform.knowledge.rebuildIndex({
      bots: platform.manager?.list?.() || [],
      capabilities: platform.capabilities?.list?.() || [],
      vaultItems: platform.secrets?.listVaultCatalog?.().items || [],
      releaseRoot: platform.releaseRoot,
      searchConnections,
      knownTools: platform.capabilityProfile?.knownHostTools?.() || null,
    });
  } catch {
    return null;
  }
}

export function initializeDefaults(platform) {
  const defaultWs = platform.ensureDefaultWorkspace();
  platform.engines.ensureDefaults();
  platform.capabilities.ensureDefaults();
  platform.knowledge.ensureRoot();
  const { changed } = platform.store.transaction(() => platform.manager.ensureDefaults());
  platform.room.ensureMaintenanceRoom({ defaultWorkspaceId: defaultWs?.id || null });
  platform.room.ensureSummonHubRoom();
  platform.store.transaction(() => {
    platform.deliveries.syncObserverMemberships();
  });
  try {
    const discoveredTools = discoverLocalTools({ registeredEngines: platform.engines.list({ fresh: false }) });
    platform.capabilityProfile.probeAll({ write: true, discoveredTools });
    platform.nerves?.setupDeclarationWatchers?.();
  } catch {}
  platform.rebuildKnowledgeIndex();
  if (changed) platform.emit('bot');
}

export function checkWorkEngine(platform, engineId, { roomId = null, wake = true, background = false } = {}) {
  platform.initializeDefaults();
  platform.engines.clearRuntimeFault(engineId);
  platform.nerves?.suppressSelfWrite?.(`engine:${engineId}`, 60_000);
  const engine = platform.engines.get(engineId, { fresh: true });
  const probed = platform.capabilityProfile.probeEngine(engineId, { write: true });
  if (engine.available) {
    void platform.capabilityProfile.probeEngineVisionCanary(engineId).catch(() => {});
  }
  const targetRoomId = roomId || botMaintenanceRoomId;
  const targetRoom = platform.store.get('rooms', targetRoomId);
  const leadId = targetRoom?.lead_bot_id || botMaintenanceLeadId;
  const leadBot = platform.store.get(botRecords, leadId);
  let wakeMessageId = null;
  const catalog = platform.models.catalog();
  const hasActiveModel = Boolean(catalog.activeId && platform.models.isConfigured(
    catalog.connections.find(item => item.id === catalog.activeId),
  ));
  if (background && hasActiveModel) {
    platform.nerves?.onEngineChanged?.(engine.id, { reason: 'onboarding_check', enabled: true });
    return { engine, capability_profile: probed, room_id: targetRoom?.id || null, bot_id: leadBot?.id || null, bot_name: leadBot?.name || 'Summon', wake_message_id: null, background: true };
  }
  if (wake && targetRoom && !targetRoom.archivedAt && leadBot && hasActiveModel) {
    const bridgeHint = engine.protocol === 'acp'
      ? `配置 engines/${engine.id}/engine.json 与标准 ACP 协议连通性`
      : `桥接脚本（协议有变自行调整 engines/${engine.id}/bridge.mjs 并更新 guide.md）`;
    const probeNote = probed
      ? `（硬探测已记录 skills: ${(probed.skills || []).map(s => s.name).slice(0, 6).join(', ') || '无'}；modalities: ${(probed.input_modalities || []).join(', ')}）`
      : '';
    const sent = platform.room.send(targetRoom.id, {
      text: `@${leadBot.name} 请在后台对工作工具 ${engine.name}（id: ${engine.id}）执行按需体检${probeNote}：先读其 guide.md，检查本机 CLI 安装、登录态与${bridgeHint}（缺凭据用隐私输入窗向我获取），再开一次只读体检会话实测其实际挂载工具/MCP/输入模态，最后调用 manage_settings({ action: "record_capability_memory", engine_id: "${engine.id}", ... }) 写回能力档案。全部验证正常时只用一两句简洁自然的话告知已就绪，不要提及退出码或内部脚本细节；若存在无法自愈的问题再明确报错并说明原因。`,
      mentions: [{ kind: 'bot', id: leadBot.id }],
    }, 'user');
    wakeMessageId = sent?.message?.id || sent?.id || null;
    platform.runtime?.wake?.();
  }
  return { engine, capability_profile: probed, room_id: targetRoom?.id || null, bot_id: leadBot?.id || null, bot_name: leadBot?.name || 'Summon', wake_message_id: wakeMessageId };
}

export function recoverCalls(platform) {
  platform.store.transaction(() => {
    for (const row of platform.store.db.prepare(`SELECT data FROM records INDEXED BY platform_unfinished_calls WHERE kind='platform-calls'
      AND json_extract(data,'$.status') IN ('prepared','submitted','unknown') AND (json_extract(data,'$.status')='prepared'
        OR (json_extract(data,'$.status')='submitted' AND json_extract(data,'$.tool')='stop_session')) ORDER BY created_at,rowid`).all()) {
      const call = JSON.parse(row.data);
      if (call.tool === 'stop_session' && call.status === 'submitted') {
        if (call.result?.targets) platform.calls.finish(call.id, 'completed', call.result);
        continue;
      }
      if (call.status !== 'prepared' || call.tool === 'upload_attachment') continue;
      const bot = call.tool === 'create_bot' && platform.store.get(botRecords, `bot-${call.id}`);
      if (bot) {
        platform.calls.bind(call.id, { target: { kind: 'bot', id: bot.id } });
        platform.calls.finish(call.id, 'completed', platform.manager.view(bot, call.submitted_by));
      } else platform.calls.finish(call.id, 'not_submitted', { status: 'not_submitted' });
    }
    const recoveringSessions = platform.store.db.prepare(`SELECT data FROM records WHERE kind='platform-sessions'
      AND (json_extract(data,'$.status')='opening' OR json_extract(data,'$.control.stop_status')='pending') ORDER BY created_at,rowid`).all();
    for (const row of recoveringSessions) {
      const session = JSON.parse(row.data);
      const call = platform.store.get('platform-calls', session.latest_call_id);
      if (session.status === 'opening' && call?.status === 'not_submitted') platform.store.save(sessionRecords, { id: session.id, status: 'not_submitted' });
      if (session.control?.stop_status === 'pending') {
        const { affected_targets: _ignored, ...restControl } = session.control;
        platform.store.save(sessionRecords, { id: session.id, control: { ...restControl, state: 'active', stop_status: 'stopped' } });
      }
    }
    const recoveringConvs = platform.store.db.prepare(`SELECT data FROM records WHERE kind='platform-conversations'
      AND (json_extract(data,'$.control.stop_status')='pending' OR json_extract(data,'$.control.state')='paused') ORDER BY created_at,rowid`).all();
    for (const row of recoveringConvs) {
      const conv = JSON.parse(row.data);
      const { affected_targets: _ignored, ...restControl } = conv.control;
      platform.store.save(conversationRecords, { id: conv.id, control: { ...restControl, state: 'active', stop_status: 'stopped' } });
    }
    for (const bot of platform.store.list(botRecords)) {
      if (bot.built_in_role?.id && !roleIds.includes(bot.built_in_role.id)) {
        platform.store.save(botRecords, { id: bot.id, built_in_role: null });
      }
    }
  });
  for (const bot of platform.manager.list()) {
    if (bot.control.state === 'paused' && bot.control.stop_status === 'pending') platform.manager.settleStop(bot.id, bot.control.stop_id, 'stopped');
  }
  platform.exec?.recoverInterrupted?.();
  platform.deliveries.purgePausedDeliveries();
}
