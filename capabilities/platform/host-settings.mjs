import { botMaintenanceRoomId } from '../bot-management/roles.mjs';
import { readHostExperience, readHostProfile } from '../memory/store.mjs';
import { compactEnginesSnapshot, compactModelsSettingsSnapshot, modelEngineSettingActions } from './model-engine-settings.mjs';
import { localWebBridge, manageHub } from './hub-settings.mjs';
import { reject } from './contract.mjs';
import { readUserProfile, writeUserProfile } from './user-profile.mjs';
import { detectAvailableTools, quickPreview, readProjectDeep } from './local-history-scanner.mjs';

export class HostSettings {
  constructor({
    store, dataRoot, models, emit, engines, deliveries, capabilityProfile, nerves, selfUpdate,
    startup, getRuntime, getSecrets, workspaceRecords, revokeSessions,
  }) {
    this.store = store;
    this.dataRoot = dataRoot;
    this.models = models;
    this.emit = emit;
    this.engines = engines;
    this.deliveries = deliveries;
    this.capabilityProfile = capabilityProfile;
    this.nerves = nerves;
    this.selfUpdate = selfUpdate;
    this.startup = startup;
    this.getSecrets = getSecrets;
    this.workspaceRecords = workspaceRecords;
    this.modelActions = {
      models, engines, emit, capabilityProfile, nerves, getRuntime, revokeSessions,
      initializeDefaults: () => startup.initializeDefaults(),
      checkWorkEngine: (id, options) => startup.checkWorkEngine(id, options),
      rebuildKnowledgeIndex: () => startup.rebuildKnowledgeIndex(),
    };
  }

  onboardingState(catalog = this.models.catalog()) {
    const saved = this.store.get('platform-settings', 'onboarding');
    const hasActiveModel = Boolean(catalog.activeId && this.models.isConfigured(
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
      return { ...saved, status: 'completed', roomId: saved.roomId || botMaintenanceRoomId, hasActiveModel: true };
    }
    return {
      id: 'onboarding',
      status: 'completed',
      roomId: botMaintenanceRoomId,
      hasActiveModel: true,
    };
  }

  startOnboarding({ checkEngine = null, skipEngine = false } = {}) {
    this.startup.initializeDefaults();
    const catalog = this.models.catalog();
    const activeConn = catalog.connections.find(item => item.id === catalog.activeId);
    const hasActiveModel = Boolean(activeConn && this.models.isConfigured(activeConn));
    if (!hasActiveModel) return this.onboardingState();

    const previous = this.store.get('platform-settings', 'onboarding');
    const nowIso = new Date().toISOString();

    let selectedEngine = null;
    if (!skipEngine && checkEngine) {
      try {
        const targetEngine = this.engines.get(checkEngine, { fresh: true });
        if (targetEngine.enabled_override === false) {
          this.engines.setEnabled(checkEngine, true);
          this.emit('engine');
        }
        selectedEngine = targetEngine;
        Promise.resolve().then(() => {
          try {
            this.startup.checkWorkEngine(checkEngine, { roomId: botMaintenanceRoomId, wake: false, background: true });
          } catch {}
        });
      } catch {}
    }

    let livingTriggeredAt = previous?.living_onboarding_triggered_at || null;
    let localPreview = null;
    const hostProfile = readHostProfile(this.dataRoot);
    if (!hostProfile?.content?.trim() && !livingTriggeredAt) {
      try {
        localPreview = detectAvailableTools({ engines: this.engines.list({ fresh: false }) });
        livingTriggeredAt = nowIso;
        this.nerves?.onHostInitialized?.({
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
    this.store.save('platform-settings', next);
    this.emit('onboarding', next);
    return { ...next, hasActiveModel, engine: selectedEngine, preview: localPreview };
  }

  finishOnboarding() {
    const current = this.onboardingState();
    const nowIso = new Date().toISOString();
    const next = {
      ...current,
      id: 'onboarding',
      status: 'completed',
      roomId: current.roomId || botMaintenanceRoomId,
      completedAt: nowIso,
    };
    this.store.save('platform-settings', next);
    this.emit('onboarding', next);
    return next;
  }

  readUiPreferences() {
    const saved = this.store.get('platform-settings', 'ui-preferences');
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

  writeUiPreferences(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      reject('invalid_ui_preferences', '外观与显示偏好格式无效');
    }
    const current = this.readUiPreferences();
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
    this.store.save('platform-settings', next);
    const view = this.readUiPreferences();
    this.emit('ui_preferences', view);
    return view;
  }

  async readSettings(args, context) {
    const section = args.section || 'all';
    const want = name => section === 'all' || section === name;
    const out = { action: 'get', section };
    if (want('general')) {
      out.general = {
        user_profile: readUserProfile(this.dataRoot),
        host_profile: readHostProfile(this.dataRoot),
        host_experience: readHostExperience(this.dataRoot),
        ui_preferences: this.readUiPreferences(),
        onboarding: this.onboardingState(),
      };
    }
    if (want('models')) {
      out.models = await compactModelsSettingsSnapshot(this.models);
    }
    if (want('engines')) {
      out.engines = {
        items: await compactEnginesSnapshot({ models: this.models, engines: this.engines }, { fresh: args.fresh === true }),
        discovered_tools: this.capabilityProfile?.discoveredTools?.() || [],
        known_tools: this.capabilityProfile?.knownHostTools?.() || {},
      };
    }
    if (want('secrets')) {
      const envList = this.getSecrets() ? await this.getSecrets().listEnvKeys() : { keys: [], path: 'vault.enc' };
      out.secrets = {
        ...envList,
        vault_items: this.getSecrets()?.listVaultCatalog?.().items || [],
      };
    }
    if (want('workspaces')) {
      out.workspaces = this.workspaceRecords().map(({ id, name, path, write, revision }) => ({ id, name, path, write, revision }));
    }
    if (want('wakeups')) {
      out.wakeups = this.deliveries.list(context).filter(item => item.rule?.kind !== 'room_base');
    }
    if (want('hub')) {
      try { out.hub = await manageHub(await localWebBridge(this.dataRoot), { action: 'status' }); }
      catch (error) { out.hub = { available: false, error: error.message }; }
    }
    if (want('updates')) {
      try { out.updates = await this.selfUpdate.execute({ action: 'status' }, context); }
      catch (error) { out.updates = { available: false, error: error.message }; }
    }
    return out;
  }

  scanHistory(args, action) {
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
      ...quickPreview({ sources: Array.isArray(args.sources) ? args.sources : null, dataRoot: this.dataRoot }),
    };
  }

  async manageSettings(args, context) {
    const action = args.action;
    const readOnlyActions = new Set(['get', 'list_env_keys', 'discover_model_choices', 'discover_engine_models', 'check_model_oauth', 'refresh_usage', 'probe_capabilities', 'scan_local_history']);
    if (context.session && !readOnlyActions.has(action)) {
      reject('configuration_forbidden', 'Work Sessions cannot modify host settings; handle settings changes from the main Room conversation', 403);
    }

    if (action === 'scan_local_history') return this.scanHistory(args, action);
    if (action === 'get') return this.readSettings(args, context);

    if (action === 'update_profile') {
      if (typeof args.display_name !== 'string') {
        reject('invalid_display_name', '请提供 1–24 个字的显示名称 display_name');
      }
      const displayName = args.display_name.trim();
      if (displayName.length < 1 || displayName.length > 24) {
        reject('invalid_display_name', '名字需要 1–24 个字');
      }
      const saved = writeUserProfile(this.dataRoot, { displayName });
      let cloudSynced = false;
      try {
        const { baseUrl, accessToken } = await localWebBridge(this.dataRoot);
        const res = await fetch(new URL('/hub/auth/profile', baseUrl), {
          method: 'PUT',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ displayName }),
          signal: AbortSignal.timeout(8000),
        });
        cloudSynced = res.ok;
      } catch {}
      this.emit('user_profile');
      return { action, user_profile: saved, cloud_synced: cloudSynced };
    }

    if (action === 'update_ui_preferences') {
      const ui_preferences = this.writeUiPreferences(args);
      return { action, ui_preferences };
    }

    const applySetting = modelEngineSettingActions.get(action);
    if (applySetting) {
      const result = await applySetting(this.modelActions, args, context);
      return { action, ...result };
    }

    if (action === 'list_env_keys') {
      const list = this.getSecrets() ? await this.getSecrets().listEnvKeys() : { keys: [], path: 'vault.enc' };
      return { action, ...list };
    }

    if (action === 'delete_env_key') {
      if (context?.actor?.kind !== 'user') {
        reject('configuration_forbidden', '为防止误删凭据，Bot 不可直接删除已保存的凭据；请引导用户在「凭据保险箱」界面手动删除。', 403);
      }
      if (!args.env_name) reject('invalid_arguments', '请提供要删除的环境变量名 env_name');
      if (!this.getSecrets()) reject('secrets_unavailable', '本机凭据服务暂不可用', 503);
      const res = await this.getSecrets().deleteEnvSecret(args.env_name);
      return { action, ...res };
    }

    reject('invalid_settings_action', `不支持的设置操作：${action}`);
  }
}
