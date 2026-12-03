import { botMaintenanceRoomId } from '../bot-management/roles.mjs';
import { readHostProfile } from '../bot-management/folders.mjs';
import { modelEngineSettingActions } from './model-engine-settings.mjs';
import { reject } from './contract.mjs';
import { readUserProfile, writeUserProfile } from './user-profile.mjs';
import { detectAvailableTools, quickPreview, readProjectDeep } from './local-history-scanner.mjs';

export function onboardingState(platform) {
  const saved = platform.store.get('platform-settings', 'onboarding');
  const catalog = platform.models.catalog();
  const hasActiveModel = Boolean(catalog.activeId && platform.models.isConfigured(
    catalog.connections.find(item => item.id === catalog.activeId),
  ));
  if (!hasActiveModel) {
    return {
      id: 'onboarding',
      status: 'awaiting_model',
      roomId: botMaintenanceRoomId,
      hasActiveModel: false,
    };
  }
  if (saved) {
    const status = saved.status === 'choosing_engine' ? 'choosing_engine' : 'completed';
    return { ...saved, status, roomId: saved.roomId || botMaintenanceRoomId, hasActiveModel: true };
  }
  return {
    id: 'onboarding',
    status: 'completed',
    roomId: botMaintenanceRoomId,
    hasActiveModel: true,
  };
}

export function startOnboarding(platform, { checkEngine = null, skipEngine = false, chooseEngine = false } = {}) {
  platform.initializeDefaults();
  const catalog = platform.models.catalog();
  const activeConn = catalog.connections.find(item => item.id === catalog.activeId);
  const hasActiveModel = Boolean(activeConn && platform.models.isConfigured(activeConn));
  if (!hasActiveModel) return platform.onboardingState();

  const previous = platform.store.get('platform-settings', 'onboarding');
  const nowIso = new Date().toISOString();

  if (chooseEngine && !skipEngine && !checkEngine) {
    const suggestedEngineId = activeConn?.kind === 'codex'
      ? 'codex'
      : activeConn?.kind === 'grok'
        ? 'grok-build'
        : activeConn?.provider === 'opencode-go' || activeConn?.provider === 'opencode'
          ? 'opencode'
          : activeConn?.provider === 'anthropic'
            ? 'claude-code'
            : null;
    const next = {
      ...(previous || {}),
      id: 'onboarding',
      status: 'choosing_engine',
      roomId: botMaintenanceRoomId,
      suggestedEngineId,
      startedAt: previous?.startedAt || nowIso,
    };
    platform.store.save('platform-settings', next);
    platform.emit('onboarding', next);
    return { ...next, hasActiveModel, engine: null };
  }

  let selectedEngine = null;
  if (!skipEngine && checkEngine) {
    try {
      const targetEngine = platform.engines.get(checkEngine, { fresh: true });
      if (targetEngine.enabled_override === false) {
        platform.engines.setEnabled(checkEngine, true);
        platform.emit('engine');
      }
      if (!platform.models.primaryEngineId?.()) {
        void Promise.resolve(platform.models.setPrimaryEngine?.(checkEngine)).catch(() => {});
      }
      selectedEngine = targetEngine;
      // Trigger non-blocking background capability inspection instead of freezing onboarding.
      Promise.resolve().then(() => {
        try {
          platform.checkWorkEngine(checkEngine, { roomId: botMaintenanceRoomId, wake: false, background: true });
        } catch {}
      });
    } catch {}
  }

  let livingTriggeredAt = previous?.living_onboarding_triggered_at || null;
  let localPreview = null;
  const hostProfile = readHostProfile(platform.dataRoot);
  if (!hostProfile?.content?.trim() && !livingTriggeredAt) {
    try {
      // Pre-consent onboarding only checks which tool folders exist on disk (0 session/project reads).
      localPreview = detectAvailableTools();
      livingTriggeredAt = nowIso;
      platform.nerves?.onHostInitialized?.({
        preview: localPreview,
        selectedEngineId: selectedEngine?.id || null,
      });
    } catch {}
  }

  const next = {
    ...(previous || {}),
    id: 'onboarding',
    status: 'completed',
    roomId: botMaintenanceRoomId,
    ...(selectedEngine ? { engineId: selectedEngine.id, engineName: selectedEngine.name } : {}),
    ...(livingTriggeredAt ? { living_onboarding_triggered_at: livingTriggeredAt } : {}),
    startedAt: previous?.startedAt || nowIso,
    completedAt: nowIso,
  };
  platform.store.save('platform-settings', next);
  platform.emit('onboarding', next);
  return { ...next, hasActiveModel, engine: selectedEngine, preview: localPreview };
}

export function finishOnboarding(platform) {
  const current = platform.onboardingState();
  const nowIso = new Date().toISOString();
  const next = {
    ...current,
    id: 'onboarding',
    status: 'completed',
    roomId: current.roomId || botMaintenanceRoomId,
    completedAt: nowIso,
  };
  platform.store.save('platform-settings', next);
  platform.emit('onboarding', next);
  return next;
}

export function readUiPreferences(platform) {
  const saved = platform.store.get('platform-settings', 'ui-preferences');
  const clampInt = (value, fallback, min, max) => (
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(min, Math.round(value)))
      : fallback
  );
  const theme = ['system', 'light', 'dark'].includes(saved?.theme) ? saved.theme : 'system';
  return {
    theme,
    desktop: {
      zoom: clampInt(saved?.desktop?.zoom, 100, 50, 160),
      font: clampInt(saved?.desktop?.font, 100, 90, 160),
    },
    mobile: {
      zoom: clampInt(saved?.mobile?.zoom, 100, 50, 160),
      font: clampInt(saved?.mobile?.font, 100, 90, 160),
    },
    updatedAt: typeof saved?.updatedAt === 'string' ? saved.updatedAt : null,
  };
}

export function writeUiPreferences(platform, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    reject('invalid_ui_preferences', '外观与显示偏好格式无效');
  }
  const current = platform.readUiPreferences();
  const clampInt = (value, fallback, min, max, label) => {
    if (value === undefined) return fallback;
    const num = Number(value);
    if (!Number.isFinite(num)) reject('invalid_ui_preferences', `${label} 必须是数字`);
    return Math.min(max, Math.max(min, Math.round(num)));
  };
  let theme = current.theme;
  if (input.theme !== undefined) {
    if (!['system', 'light', 'dark'].includes(input.theme)) {
      reject('invalid_ui_preferences', '主题只能设为 system、light 或 dark');
    }
    theme = input.theme;
  }
  const reset = input.reset_display === true || input.resetDisplay === true;
  const baseDesktop = reset ? { zoom: 100, font: 100 } : current.desktop;
  const baseMobile = reset ? { zoom: 100, font: 100 } : current.mobile;
  const desktop = {
    zoom: clampInt(input.desktop_zoom ?? input.desktop?.zoom, baseDesktop.zoom, 50, 160, '电脑页面缩放'),
    font: clampInt(input.desktop_font ?? input.desktop?.font, baseDesktop.font, 90, 160, '电脑文字大小'),
  };
  const mobile = {
    zoom: clampInt(input.mobile_zoom ?? input.mobile?.zoom, baseMobile.zoom, 50, 160, '手机页面缩放'),
    font: clampInt(input.mobile_font ?? input.mobile?.font, baseMobile.font, 90, 160, '手机文字大小'),
  };
  const next = {
    id: 'ui-preferences',
    theme,
    desktop,
    mobile,
    updatedAt: new Date().toISOString(),
  };
  platform.store.save('platform-settings', next);
  const view = platform.readUiPreferences();
  platform.emit('ui_preferences', view);
  return view;
}

export async function manageSettings(platform, args, context) {
  const action = args.action;
  const readOnlyActions = new Set(['get', 'list_env_keys', 'discover_model_choices', 'discover_engine_models', 'check_model_oauth', 'refresh_usage', 'probe_capabilities', 'scan_local_history']);
  if (context.session && !readOnlyActions.has(action)) {
    reject('configuration_forbidden', 'Work Sessions cannot modify host settings; handle settings changes from the main Room conversation', 403);
  }

  if (action === 'scan_local_history') {
    const stage = args.stage || 'preview';
    if (stage === 'deep') {
      const projects = Array.isArray(args.projects) ? args.projects : [];
      if (!projects.length) reject('invalid_arguments', '深度扫描需要提供用户勾选的 projects 列表');
      return {
        action,
        stage: 'deep',
        ...readProjectDeep(projects, { sources: Array.isArray(args.sources) ? args.sources : null }),
      };
    }
    return {
      action,
      stage: 'preview',
      ...quickPreview({ sources: Array.isArray(args.sources) ? args.sources : null, dataRoot: platform.dataRoot }),
    };
  }

  if (action === 'get') {
    const section = args.section || 'all';
    const want = name => section === 'all' || section === name;
    const out = { action: 'get', section };
    if (want('general')) {
      out.general = {
        user_profile: readUserProfile(platform.dataRoot),
        host_profile: readHostProfile(platform.dataRoot),
        ui_preferences: platform.readUiPreferences(),
        onboarding: platform.onboardingState(),
      };
    }
    if (want('models')) {
      out.models = await platform.compactModelsSettingsSnapshot();
    }
    if (want('engines')) {
      out.engines = {
        primary_engine_id: platform.models.primaryEngineId?.() ?? null,
        items: await platform.compactEnginesSnapshot({ fresh: args.fresh === true }),
      };
    }
    if (want('secrets')) {
      const envList = platform.secrets ? await platform.secrets.listEnvKeys() : { keys: [], path: 'runtime.env' };
      out.secrets = {
        ...envList,
        vault_items: platform.secrets?.listVaultCatalog?.().items || [],
      };
    }
    if (want('workspaces')) {
      out.workspaces = platform.workspaceRecords().map(({ id, name, path, write, revision }) => ({ id, name, path, write, revision }));
    }
    if (want('wakeups')) {
      out.wakeups = platform.deliveries.list(context).filter(item => item.rule?.kind !== 'room_base');
    }
    if (want('hub')) {
      try { out.hub = await platform.manageHub({ action: 'status' }); }
      catch (error) { out.hub = { available: false, error: error.message }; }
    }
    if (want('updates')) {
      try { out.updates = await platform.selfUpdate.execute({ action: 'status' }, context); }
      catch (error) { out.updates = { available: false, error: error.message }; }
    }
    return out;
  }

  if (action === 'update_profile') {
    if (typeof args.display_name !== 'string') {
      reject('invalid_display_name', '请提供 1–24 个字的显示名称 display_name');
    }
    const displayName = args.display_name.trim();
    if (displayName.length < 1 || displayName.length > 24) {
      reject('invalid_display_name', '名字需要 1–24 个字');
    }
    const saved = writeUserProfile(platform.dataRoot, { displayName });
    let cloudSynced = false;
    try {
      const { baseUrl, accessToken } = await platform.localWebBridge();
      const res = await fetch(new URL('/hub/auth/profile', baseUrl), {
        method: 'PUT',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ displayName }),
        signal: AbortSignal.timeout(8000),
      });
      cloudSynced = res.ok;
    } catch {}
    platform.emit('user_profile');
    return { action, user_profile: saved, cloud_synced: cloudSynced };
  }

  if (action === 'update_ui_preferences') {
    const ui_preferences = platform.writeUiPreferences(args);
    return { action, ui_preferences };
  }

  const applySetting = modelEngineSettingActions.get(action);
  if (applySetting) {
    const result = await applySetting(platform, args, context);
    return { action, ...result };
  }

  if (action === 'list_env_keys') {
    const list = platform.secrets ? await platform.secrets.listEnvKeys() : { keys: [], path: 'runtime.env' };
    return { action, ...list };
  }

  if (action === 'delete_env_key') {
    if (!args.env_name) reject('invalid_arguments', '请提供要删除的环境变量名 env_name');
    if (!platform.secrets) reject('secrets_unavailable', '本机凭据服务暂不可用', 503);
    const res = await platform.secrets.deleteEnvSecret(args.env_name);
    return { action, ...res };
  }

  reject('invalid_settings_action', `不支持的设置操作：${action}`);
}
