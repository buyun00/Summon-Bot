import { randomUUID } from 'node:crypto';
import { existsSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { botMaintenanceLeadId, botMaintenanceRoomId, eggbotRole } from '../bot-management/roles.mjs';
import { expandHomePath } from '../engines/service.mjs';
import { backoffMinutesFor, effectiveEnergy } from './attention-field.mjs';
import { keyOf, reject } from './contract.mjs';

const SETTINGS_KEY = 'proactive-settings';
const DEBOUNCE_MS = 3_000;
const DEFAULT_SUPPRESS_TTL_MS = 15_000;
const TICK_MIN_INTERVAL_MS = 15_000;
const PRESENCE_EVAL_MIN_GAP_MS = 20 * 60_000;
const ACTIVE_DEVICE_TTL_MS = 60_000;
const COMPOSING_TTL_MS = 12_000;
const ROOM_SUBJECT_COOLDOWN_MS = 60 * 60_000;
const MAX_EXTERNAL_CHECK_RETRIES = 5;
const SUBSTANTIVE_TASK_MIN_MS = 3 * 60_000;
const CONSOLIDATE_SILENCE_BUFFER_MS = 2 * 60_000;
const PROMOTE_SILENCE_BUFFER_MS = 3 * 60_000;

const DEFAULT_PROACTIVE_SETTINGS = Object.freeze({
  implicit_proactive_enabled: true,
  discovery_enabled: true,
  l4_shadow_enabled: false,
  quiet_hours: {
    enabled: false,
    start: '23:00',
    end: '08:00',
    timezone: 'Asia/Shanghai',
  },
  // Legacy preset values are only treated as display hints unless explicitly configured by the user.
  hourly_glance_limit: null,
  hourly_private_main_limit: null,
  daily_autonomous_call_limit: null,
  daily_autonomous_token_limit: null,
  daily_autonomous_cost_usd: null,
  max_concurrent_autonomous: null,
});

function normalizeKey(value) {
  return String(value || '').replace(/\\/g, '/').trim().toLowerCase();
}

function parseClockMinutes(hhmm) {
  const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function currentClockMinutes(nowMs, timezone) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || undefined,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(nowMs));
    const h = Number(parts.find(p => p.type === 'hour')?.value ?? 0);
    const m = Number(parts.find(p => p.type === 'minute')?.value ?? 0);
    return (h % 24) * 60 + m;
  } catch {
    const d = new Date(nowMs);
    return d.getHours() * 60 + d.getMinutes();
  }
}

export class ActivationNerves {
  constructor(platform) {
    this.platform = platform;
    this.watchers = [];
    this.debounceTimers = new Map();
    this.selfWriteSuppressions = new Map(); // normalizedKey -> expiresAtMs
    this.activeDevices = new Map(); // deviceId -> { device_id, active_room_id, visible, last_seen_at_ms, last_seen_at }
    this.roomSubjectLastNudge = new Map(); // keyOf(roomId, subject) -> ms
    this.lastPresenceEvalAtMs = 0;
    this.lastRoomPresenceEvalAtMs = new Map();
    this.lastTickMs = 0;
    this.started = false;
    this.closed = false;
  }

  start() {
    if (this.started || this.closed) return;
    this.started = true;
    this.setupDeclarationWatchers();
  }

  close() {
    this.closed = true;
    for (const timer of this.debounceTimers.values()) clearTimeout(timer);
    this.debounceTimers.clear();
    for (const w of this.watchers) {
      try { w.close(); } catch {}
    }
    this.watchers = [];
  }

  // --- Self-write suppression (breaks watch/self-probe loops) ---

  suppressSelfWrite(keyOrPath, ttlMs = DEFAULT_SUPPRESS_TTL_MS) {
    const k = normalizeKey(keyOrPath);
    if (!k) return;
    const until = Date.now() + Math.max(1000, ttlMs);
    const prev = this.selfWriteSuppressions.get(k) || 0;
    if (until > prev) this.selfWriteSuppressions.set(k, until);
    if (this.selfWriteSuppressions.size > 200) this.pruneSuppressions();
  }

  isSelfWriteSuppressed(keyOrPath, nowMs = Date.now()) {
    const k = normalizeKey(keyOrPath);
    if (!k) return false;
    const direct = this.selfWriteSuppressions.get(k);
    if (direct && direct > nowMs) return true;
    for (const [entry, expires] of this.selfWriteSuppressions.entries()) {
      if (expires <= nowMs) {
        this.selfWriteSuppressions.delete(entry);
        continue;
      }
      if (k.startsWith(entry) || entry.startsWith(k)) return true;
    }
    return false;
  }

  pruneSuppressions(nowMs = Date.now()) {
    for (const [k, exp] of this.selfWriteSuppressions.entries()) {
      if (exp <= nowMs) this.selfWriteSuppressions.delete(k);
    }
  }

  // --- Proactive settings & outbound guardrails ---

  readProactiveSettings() {
    const saved = this.platform.store.get('platform-settings', SETTINGS_KEY) || {};
    const qh = saved.quiet_hours && typeof saved.quiet_hours === 'object' ? saved.quiet_hours : {};
    const savedLimits = saved.user_configured_limits && typeof saved.user_configured_limits === 'object'
      ? saved.user_configured_limits
      : {};
    // Preserve explicit user-saved limits (including pre-migration non-default hourly limits) without reviving rigid platform defaults
    const userGlance = Number.isSafeInteger(savedLimits.hourly_glance_limit) && savedLimits.hourly_glance_limit >= 1
      ? savedLimits.hourly_glance_limit
      : (Number.isSafeInteger(saved.hourly_glance_limit) && saved.hourly_glance_limit >= 1 && saved.hourly_glance_limit !== 20
        ? saved.hourly_glance_limit
        : null);
    const userPrivateMain = Number.isSafeInteger(savedLimits.hourly_private_main_limit) && savedLimits.hourly_private_main_limit >= 1
      ? savedLimits.hourly_private_main_limit
      : (Number.isSafeInteger(saved.hourly_private_main_limit) && saved.hourly_private_main_limit >= 1 && saved.hourly_private_main_limit !== 6
        ? saved.hourly_private_main_limit
        : null);
    const userDailyCalls = Number.isSafeInteger(savedLimits.daily_autonomous_call_limit) && savedLimits.daily_autonomous_call_limit >= 1
      ? savedLimits.daily_autonomous_call_limit
      : null;
    const userDailyTokens = Number.isSafeInteger(savedLimits.daily_autonomous_token_limit) && savedLimits.daily_autonomous_token_limit >= 1000
      ? savedLimits.daily_autonomous_token_limit
      : null;
    const userDailyCostUsd = Number.isFinite(Number(savedLimits.daily_autonomous_cost_usd)) && Number(savedLimits.daily_autonomous_cost_usd) >= 0
      ? Number(savedLimits.daily_autonomous_cost_usd)
      : null;
    const userMaxConc = Number.isSafeInteger(savedLimits.max_concurrent_autonomous) && savedLimits.max_concurrent_autonomous >= 1
      ? savedLimits.max_concurrent_autonomous
      : null;
    const userConfiguredLimits = {
      ...(userGlance != null ? { hourly_glance_limit: userGlance } : {}),
      ...(userPrivateMain != null ? { hourly_private_main_limit: userPrivateMain } : {}),
      ...(userDailyCalls != null ? { daily_autonomous_call_limit: userDailyCalls } : {}),
      ...(userDailyTokens != null ? { daily_autonomous_token_limit: userDailyTokens } : {}),
      ...(userDailyCostUsd != null ? { daily_autonomous_cost_usd: userDailyCostUsd } : {}),
      ...(userMaxConc != null ? { max_concurrent_autonomous: userMaxConc } : {}),
    };
    return {
      implicit_proactive_enabled: saved.implicit_proactive_enabled !== false,
      discovery_enabled: saved.discovery_enabled !== false,
      l4_shadow_enabled: saved.l4_shadow_enabled === true,
      quiet_hours: {
        enabled: qh.enabled === true,
        start: parseClockMinutes(qh.start) != null ? String(qh.start).trim() : DEFAULT_PROACTIVE_SETTINGS.quiet_hours.start,
        end: parseClockMinutes(qh.end) != null ? String(qh.end).trim() : DEFAULT_PROACTIVE_SETTINGS.quiet_hours.end,
        timezone: typeof qh.timezone === 'string' && qh.timezone.trim() ? qh.timezone.trim() : DEFAULT_PROACTIVE_SETTINGS.quiet_hours.timezone,
      },
      hourly_glance_limit: userGlance,
      hourly_private_main_limit: userPrivateMain,
      daily_autonomous_call_limit: userDailyCalls,
      daily_autonomous_token_limit: userDailyTokens,
      daily_autonomous_cost_usd: userDailyCostUsd,
      max_concurrent_autonomous: userMaxConc,
      user_configured_limits: userConfiguredLimits,
      updated_at: saved.updated_at || null,
    };
  }

  writeProactiveSettings(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      reject('invalid_arguments', '主动设置参数格式无效');
    }
    const current = this.readProactiveSettings();
    const nextQh = { ...current.quiet_hours };
    if (input.quiet_hours && typeof input.quiet_hours === 'object') {
      if (input.quiet_hours.enabled !== undefined) nextQh.enabled = Boolean(input.quiet_hours.enabled);
      if (input.quiet_hours.start !== undefined) {
        if (parseClockMinutes(input.quiet_hours.start) == null) reject('invalid_arguments', '勿扰开始时间格式须为 HH:MM');
        nextQh.start = String(input.quiet_hours.start).trim();
      }
      if (input.quiet_hours.end !== undefined) {
        if (parseClockMinutes(input.quiet_hours.end) == null) reject('invalid_arguments', '勿扰结束时间格式须为 HH:MM');
        nextQh.end = String(input.quiet_hours.end).trim();
      }
      if (typeof input.quiet_hours.timezone === 'string' && input.quiet_hours.timezone.trim()) {
        nextQh.timezone = input.quiet_hours.timezone.trim().slice(0, 64);
      }
    }
    const parseOptionalInt = (val, fallback, min, max, label) => {
      if (val === undefined) return fallback;
      if (val === null || val === '') return null;
      const n = Math.round(Number(val));
      if (!Number.isFinite(n) || n < min || n > max) reject('invalid_arguments', `${label}必须在 ${min} 至 ${max} 之间`);
      return n;
    };
    const parseOptionalCost = (val, fallback) => {
      if (val === undefined) return fallback;
      if (val === null || val === '') return null;
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0 || n > 10000) reject('invalid_arguments', '每日自主费用上限必须在 0 至 10000 USD 之间');
      return Number(n.toFixed(4));
    };
    const nextLimits = { ...(current.user_configured_limits || {}) };
    const assignLimit = (key, val) => {
      if (val === null) delete nextLimits[key];
      else if (val !== undefined) nextLimits[key] = val;
    };
    assignLimit('hourly_glance_limit', parseOptionalInt(input.hourly_glance_limit, current.hourly_glance_limit, 1, 200, '每小时轻判上限'));
    assignLimit('hourly_private_main_limit', parseOptionalInt(input.hourly_private_main_limit, current.hourly_private_main_limit, 1, 60, '每小时后台主运行上限'));
    assignLimit('daily_autonomous_call_limit', parseOptionalInt(input.daily_autonomous_call_limit, current.daily_autonomous_call_limit, 1, 500, '每日自主调用上限'));
    assignLimit('daily_autonomous_token_limit', parseOptionalInt(input.daily_autonomous_token_limit, current.daily_autonomous_token_limit, 1000, 50_000_000, '每日自主 Token 上限'));
    assignLimit('daily_autonomous_cost_usd', parseOptionalCost(input.daily_autonomous_cost_usd, current.daily_autonomous_cost_usd));
    assignLimit('max_concurrent_autonomous', parseOptionalInt(input.max_concurrent_autonomous, current.max_concurrent_autonomous, 1, 12, '最大并发自主任务数'));

    const saved = this.platform.store.save('platform-settings', {
      id: SETTINGS_KEY,
      implicit_proactive_enabled: input.implicit_proactive_enabled !== undefined
        ? Boolean(input.implicit_proactive_enabled)
        : current.implicit_proactive_enabled,
      discovery_enabled: input.discovery_enabled !== undefined
        ? Boolean(input.discovery_enabled)
        : current.discovery_enabled,
      l4_shadow_enabled: input.l4_shadow_enabled !== undefined
        ? Boolean(input.l4_shadow_enabled)
        : current.l4_shadow_enabled,
      quiet_hours: nextQh,
      hourly_glance_limit: nextLimits.hourly_glance_limit ?? null,
      hourly_private_main_limit: nextLimits.hourly_private_main_limit ?? null,
      user_configured_limits: nextLimits,
      updated_at: new Date().toISOString(),
    });
    this.platform.emit('field', { action: 'proactive_settings' });
    return this.readProactiveSettings(saved);
  }

  isQuietHours(nowMs = Date.now()) {
    const settings = this.readProactiveSettings();
    if (!settings.quiet_hours.enabled) return false;
    const start = parseClockMinutes(settings.quiet_hours.start);
    const end = parseClockMinutes(settings.quiet_hours.end);
    if (start == null || end == null || start === end) return false;
    const cur = currentClockMinutes(nowMs, settings.quiet_hours.timezone);
    return start < end ? (cur >= start && cur < end) : (cur >= start || cur < end);
  }

  canSendProactiveRoomMessage(roomId, tension = null, nowMs = Date.now()) {
    if (!roomId) return { allowed: false, reason: 'missing_room', downgrade: 'idea' };
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.archivedAt) return { allowed: false, reason: 'room_unavailable', downgrade: 'defer' };
    // Initial onboarding welcome is user-initiated setup landing, always allowed.
    if (tension?.domain === 'host.onboarding') return { allowed: true };
    const settings = this.readProactiveSettings();
    if (!settings.implicit_proactive_enabled) {
      return { allowed: false, reason: 'implicit_proactive_disabled', downgrade: 'idea' };
    }
    const policy = room.initiative_policy || (room.id === 'summon-hub' ? 'ambient' : 'important_only');
    if (policy === 'off') {
      return { allowed: false, reason: 'room_initiative_off', downgrade: 'idea' };
    }
    if (this.isQuietHours(nowMs)) {
      return { allowed: false, reason: 'quiet_hours', downgrade: 'defer' };
    }
    if (tension?.subject) {
      const nudgeKey = keyOf(roomId, tension.subject);
      const last = this.roomSubjectLastNudge.get(nudgeKey) || 0;
      if (nowMs - last < ROOM_SUBJECT_COOLDOWN_MS) {
        return { allowed: false, reason: 'subject_cooldown', downgrade: 'defer' };
      }
    }
    return { allowed: true, initiative_policy: policy };
  }

  noteProactiveRoomMessageSent(roomId, subject) {
    if (!roomId || !subject) return;
    this.roomSubjectLastNudge.set(keyOf(roomId, subject), Date.now());
  }

  // --- Nerve A: Environment Reflex (strictly declaration/config paths, NEVER sessions/) ---

  setupDeclarationWatchers() {
    for (const w of this.watchers) {
      try { w.close(); } catch {}
    }
    this.watchers = [];

    const home = homedir();
    const dataRoot = resolve(this.platform.dataRoot);
    const targets = [];
    const seen = new Set();
    const addTarget = (key, rawPath, { recursive = true, files = null, filter = null } = {}) => {
      const abs = expandHomePath(rawPath);
      if (!abs || !existsSync(abs)) return;
      const norm = normalizeKey(`${abs}|${recursive ? '1' : '0'}`);
      if (seen.has(norm)) return;
      seen.add(norm);
      const fileSet = Array.isArray(files) && files.length ? new Set(files.map(f => f.toLowerCase())) : null;
      const matcher = filter || (name => {
        if (!name) return !fileSet;
        if (/\.tmp|node_modules/i.test(name)) return false;
        if (fileSet) return fileSet.has(name.split('/').pop().toLowerCase());
        return true;
      });
      targets.push({ key, path: abs, recursive: Boolean(recursive), filter: matcher });
    };

    // Dynamically driven by registered engines' declared watch_paths
    for (const eng of (this.platform.engines?.list?.({ fresh: false }) || [])) {
      for (const wp of (eng.watch_paths || [])) {
        addTarget(`${eng.id}-watch`, wp.path, { recursive: wp.recursive, files: wp.files || null });
      }
    }
    // Also watch any discovered tools' declared watch_paths
    for (const disc of (this.platform.capabilityProfile?.discoveredTools?.() || [])) {
      for (const wp of (disc.watch_paths || [])) {
        addTarget(`${disc.id}-watch`, wp.path, { recursive: wp.recursive, files: wp.files || null });
      }
    }

    // Shared universal capability roots
    addTarget('agents-skills', join(home, '.agents', 'skills'), { recursive: true });
    addTarget('summon-skills', join(dataRoot, 'skills'), { recursive: true });
    addTarget('summon-engines', join(dataRoot, 'engines'), {
      recursive: true,
      filter: name => Boolean(name && /(?:engine\.json|bridge\.mjs|guide\.md)$/i.test(name)),
    });

    for (const target of targets) {
      try {
        const watcher = watch(target.path, { recursive: Boolean(target.recursive), persistent: false }, (_eventType, filename) => {
          if (this.closed) return;
          const rel = typeof filename === 'string' ? filename.replace(/\\/g, '/') : '';
          // Hard guard: never react to session/log/tmp/internal updater writes even if OS emits parent events.
          if (/(?:^|\/)(?:sessions|projects|logs|\.tmp|\.system|\.git|cache|__pycache__|history\.jsonl|auth\.json)(?:\/|$)/i.test(rel)) return;
          if (!target.filter(rel)) return;
          const fullPath = rel ? join(target.path, rel) : target.path;
          if (this.isSelfWriteSuppressed(fullPath) || this.isSelfWriteSuppressed(target.path)) return;
          this.scheduleDeclarationReflex(target.key, fullPath, rel);
        });
        watcher.on('error', () => {});
        this.watchers.push(watcher);
      } catch {
        // Non-fatal on platforms/paths without fs.watch support
      }
    }
  }

  scheduleDeclarationReflex(watchKey, fullPath, rel) {
    const existing = this.debounceTimers.get(watchKey);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.debounceTimers.delete(watchKey);
      if (this.closed || this.platform.draining) return;
      if (this.isSelfWriteSuppressed(fullPath)) return;
      this.handleDeclarationChange(watchKey, fullPath, rel);
    }, DEBOUNCE_MS);
    timer.unref?.();
    this.debounceTimers.set(watchKey, timer);
  }

  handleDeclarationChange(watchKey, fullPath, rel) {
    try {
      const prevFp = this.platform.capabilityProfile?.fingerprint?.() || '';
      const refreshed = this.platform.capabilityProfile?.probeAll?.({ write: true }) || null;
      const nextFp = refreshed?.signature || this.platform.capabilityProfile?.fingerprint?.() || '';
      if (prevFp && nextFp && prevFp === nextFp) return;

      const subject = `env:declarations:${watchKey}`;
      const tension = this.platform.field.postTension({
        domain: 'capability',
        subject,
        summary: `检测到本机能力声明目录变动（${watchKey}${rel ? ` / ${rel}` : ''}），已自动刷新硬探测能力档案，必要时核查是否新增可用技能或引擎变动。`,
        visibility: 'shared_signal',
        room_id: botMaintenanceRoomId,
        owner_hint: botMaintenanceLeadId,
        evidence_refs: [{ kind: 'external_event', id: `fs:${watchKey}:${Date.now()}` }],
        energy: 0.65,
        expires_in_hours: 12,
      }, { kind: 'platform', id: 'platform' });

      this.triggerFieldActivate(botMaintenanceLeadId, tension, {
        sourceKey: `fs:${watchKey}`,
        fingerprint: nextFp,
        triggerType: 'env_declaration_change',
      });
      const sig = {
        signal_type: 'env_declaration_change',
        source_id: `fs:${watchKey}`,
        source_type: 'capability',
        version: nextFp || String(Date.now()),
        summary: `本机能力声明目录变动（${watchKey}${rel ? ` / ${rel}` : ''}）`,
        capability_tags: ['capability', watchKey],
      };
      this.platform.cognitionStore?.noteDiscoverySignal?.(sig);
      this.platform.attentionScheduler?.propagateSignalToDormantItems?.(sig);
    } catch {}
  }

  onHostInitialized({ preview = null, selectedEngineId = null } = {}) {
    if (this.closed || !this.platform.field) return null;
    const toolsDetected = Array.isArray(preview?.tools) ? preview.tools.map(t => t.name || t.id).filter(Boolean) : [];
    const projectTitles = Array.isArray(preview?.projects) ? preview.projects.slice(0, 6).map(p => p.name || p.title).filter(Boolean) : [];
    const summaryParts = ['首次初始化已进入默认维护群，请向用户自然破冰并引导个性化识人建队。'];
    if (selectedEngineId) summaryParts.push(`用户刚选择了工作引擎 ${selectedEngineId}（后台正在异步体检）。`);
    if (toolsDetected.length) summaryParts.push(`本机检测到已安装工具：${toolsDetected.join('、')}（尚未读取任何会话或项目内容，请先征得用户同意并确认范围后再扫描）。`);
    if (projectTitles.length) summaryParts.push(`近期活跃工作预览：${projectTitles.join('、')}。`);

    const tension = this.platform.field.postTension({
      domain: 'host.onboarding',
      subject: 'host:initial-onboarding',
      summary: summaryParts.join(' '),
      visibility: 'domain_private',
      room_id: botMaintenanceRoomId,
      owner_hint: botMaintenanceLeadId,
      evidence_refs: [{ kind: 'external_event', id: `host.onboarding:${Date.now()}` }],
      energy: 0.98,
      expires_in_hours: 168,
      meta: { preview, selected_engine_id: selectedEngineId || null },
    }, { kind: 'platform', id: 'platform' });

    this.triggerFieldActivate(botMaintenanceLeadId, tension, {
      sourceKey: 'host:onboarding',
      fingerprint: `onboarding:${selectedEngineId || 'none'}:${toolsDetected.join(',')}`,
      triggerType: 'host_initialized',
      bypassGuard: true,
    });
    return tension;
  }

  onEngineChanged(engineId, { reason = 'updated', enabled = true } = {}) {
    if (this.closed || !engineId || !this.platform.field) return null;
    this.suppressSelfWrite(`engine:${engineId}`, 30_000);
    try { this.platform.capabilityProfile?.probeEngine?.(engineId, { write: true }); } catch {}
    if (!enabled) return null;

    const tension = this.platform.field.postTension({
      domain: 'capability',
      subject: `engine:${engineId}`,
      summary: `工作引擎 ${engineId} 发生配置变动（${reason}），需要后台确认连通性、挂载技能与能力档案。`,
      visibility: 'shared_signal',
      room_id: botMaintenanceRoomId,
      owner_hint: botMaintenanceLeadId,
      evidence_refs: [{ kind: 'external_event', id: `engine:${engineId}:${reason}:${Date.now()}` }],
      energy: 0.78,
      expires_in_hours: 24,
      meta: { engine_id: engineId, reason },
    }, { kind: 'platform', id: 'platform' });

    this.triggerFieldActivate(botMaintenanceLeadId, tension, {
      sourceKey: `engine:${engineId}`,
      fingerprint: `${engineId}:${reason}`,
      triggerType: 'engine_changed',
    });
    try {
      this.platform.attentionScheduler?.pollDueSubscriptions?.(Date.now(), { forceSourceTypes: ['account_availability'] });
      const sig = {
        signal_type: 'engine_changed',
        source_id: `engine:${engineId}`,
        source_type: 'account_availability',
        item_id: engineId,
        version: `${engineId}:${reason}:${Date.now()}`,
        summary: `工作引擎 ${engineId} 发生配置变动（${reason}）`,
        capability_tags: ['account_availability', 'engines', engineId],
      };
      this.platform.cognitionStore?.noteDiscoverySignal?.(sig);
      this.platform.attentionScheduler?.propagateSignalToDormantItems?.(sig);
    } catch {}
    return tension;
  }

  onConnectionChanged(connectionId, { reason = 'updated' } = {}) {
    if (this.closed || !connectionId) return null;
    this.suppressSelfWrite(`connection:${connectionId}`, 15_000);
    try { this.platform.capabilityProfile?.invalidateConnection?.(connectionId, { write: true }); } catch {}
    try { this.platform.rebuildKnowledgeIndex?.(); } catch {}
    try {
      this.platform.attentionScheduler?.pollDueSubscriptions?.(Date.now(), { forceSourceTypes: ['model_catalog'] });
      const sig = {
        signal_type: 'connection_changed',
        source_id: `connection:${connectionId}`,
        source_type: 'model_catalog',
        item_id: connectionId,
        version: `${connectionId}:${reason}:${Date.now()}`,
        summary: `模型连接 ${connectionId} 配置变动（${reason}）`,
        capability_tags: ['model_catalog', 'models', connectionId],
      };
      this.platform.cognitionStore?.noteDiscoverySignal?.(sig);
      this.platform.attentionScheduler?.propagateSignalToDormantItems?.(sig);
    } catch {}
    return { connection_id: connectionId, reason };
  }

  #postSpeedQuotaTension(ctx, { triggerType = 'speed_quota_update', evidenceId = null, fingerprint = '', userMessageNote = '' } = {}) {
    if (!ctx?.tank_id || !ctx.primary_room_id || !this.platform.field) return null;
    const room = this.platform.store.get('rooms', ctx.primary_room_id);
    if (!room || room.archivedAt) return null;

    const nowMs = Date.now();
    const quiet = this.isQuietHours(nowMs);
    const subject = `speed:quota:${ctx.tank_id}`;

    // Deduplicate across rooms sharing the same quota tank: resolve older room's tension when primary room shifts
    try {
      const existingSameTank = this.platform.field.listTensions({
        actor: { kind: 'user', id: 'user' },
        domain: 'room.work',
        tension_type: 'interaction',
      }).filter(t => t.subject === subject && (t.room_id || null) !== ctx.primary_room_id);
      for (const old of existingSameTank) {
        try {
          this.platform.field.resolveTension(old.id, old.revision, { kind: 'platform', id: 'platform' }, '同一额度池主协调群已切换');
        } catch {}
      }
    } catch {}

    const winSummary = (ctx.quota?.windows || [])
      .map(w => `${w.label || w.name || '额度'}剩余 ${w.remaining_percent != null ? `${Math.round(w.remaining_percent)}%` : '未知'}${w.resets_at ? `(${w.resets_at}重置)` : ''}`)
      .join('；');
    const cardInfo = ctx.quota?.reset_credits?.status === 'known'
      ? `；重置卡 ${ctx.quota.reset_credits.availableCount ?? 0} 张`
      : '';
    const sharedInfo = ctx.shared_accelerated_room_count > 1
      ? `（另有 ${ctx.shared_accelerated_room_count - 1} 个群共用同一额度池开启了加速）`
      : '';
    const resetInfo = Array.isArray(ctx.reset_window_names) && ctx.reset_window_names.length
      ? `（${ctx.reset_window_names.join('、')} 刚自然重置，请核实其余窗口是否仍需提醒）`
      : '';
    const summary = `${userMessageNote ? `${userMessageNote} ` : ''}本群开启了 ${ctx.primary_setting?.label || ctx.primary_setting?.speed || 'Fast'} 加速，当前额度：${winSummary || ctx.quota?.balance_label || '详见结构化上下文'}${cardInfo}${sharedInfo}${resetInfo}。请结合本群近期计划与各窗口节奏评估是否需要给用户轻提醒（绝不自动关闭加速或动用重置卡）。`;

    // Privacy-safe quota meta: strip raw credit IDs and never include other rooms' IDs or snapshot signatures
    const safeQuota = ctx.quota ? {
      ...ctx.quota,
      reset_credits: ctx.quota.reset_credits ? {
        ...ctx.quota.reset_credits,
        credits: (ctx.quota.reset_credits.credits || []).map(({ id: _dropId, ...rest }) => rest),
      } : ctx.quota.reset_credits,
    } : null;

    const tension = this.platform.field.postTension({
      domain: 'room.work',
      tension_type: 'interaction',
      subject,
      summary,
      visibility: 'domain_private',
      room_id: ctx.primary_room_id,
      owner_hint: room.lead_bot_id || null,
      needs_external_check: true,
      check_hint: '核实实时额度、各窗口重置时间、重置卡状态与用户近期节奏，评估是否发布 panel 或 private_card 加速建议。',
      evidence_refs: [{ kind: triggerType === 'speed_user_message' ? 'user_message' : 'external_event', id: evidenceId || `speed_quota:${ctx.tank_id}:${nowMs}` }],
      energy: 0.72,
      expires_in_hours: 12,
      meta: {
        speed_quota_context: {
          tank_id: ctx.tank_id,
          quota: safeQuota,
          primary_setting: ctx.primary_setting,
          shared_accelerated_room_count: ctx.shared_accelerated_room_count,
          shared_accelerated_scope_count: ctx.shared_accelerated_scope_count,
          reset_detected: Boolean(ctx.reset_detected),
          reset_window_names: ctx.reset_window_names || [],
          reset_credits_changed: Boolean(ctx.reset_credits_changed),
          activity: ctx.activity,
        },
      },
    }, { kind: 'platform', id: 'platform' });

    if (!quiet) {
      const targetBotId = this.resolveTargetBotForTension(tension);
      if (targetBotId) {
        this.triggerFieldActivate(targetBotId, tension, {
          sourceKey: subject,
          fingerprint: fingerprint || `t:${nowMs}`,
          triggerType,
        });
      }
    }
    return tension;
  }

  onQuotaUsageUpdated() {
    if (this.closed || this.platform.draining || !this.platform.field || !this.platform.inferenceSpeed) return [];
    let contexts = [];
    try {
      contexts = this.platform.inferenceSpeed.onQuotaUpdated() || [];
    } catch {
      return [];
    }
    if (!contexts.length) return [];
    const posted = [];
    for (const ctx of contexts) {
      if (!ctx?.tank_id || !ctx.primary_room_id) continue;
      if (!ctx.changed || !ctx.has_activity) continue;
      const tension = this.#postSpeedQuotaTension(ctx, {
        triggerType: 'speed_quota_update',
        fingerprint: ctx.snapshot_signature,
      });
      if (tension) posted.push(tension);
      this.platform.inferenceSpeed.markTankEvaluated(ctx.tank_id, ctx.snapshot_signature);
    }
    return posted;
  }

  onAcceleratedRoomUserMessage(roomId, message = null) {
    if (this.closed || this.platform.draining || !roomId || !this.platform.field || !this.platform.inferenceSpeed) return [];
    let contexts = [];
    try {
      contexts = this.platform.inferenceSpeed.getActiveTankContextsForRoom?.(roomId) || [];
    } catch {
      return [];
    }
    if (!contexts.length) return [];
    const posted = [];
    for (const ctx of contexts) {
      const msgKey = message?.id || String(Date.now());
      const tension = this.#postSpeedQuotaTension(ctx, {
        triggerType: 'speed_user_message',
        evidenceId: message?.id || `speed_user_msg:${roomId}:${msgKey}`,
        fingerprint: `user_msg:${roomId}:${msgKey}`,
        userMessageNote: '用户在加速群发送了新消息，请结合最新上下文判断其日程或额度预留需求是否发生变化。',
      });
      if (tension) posted.push(tension);
    }
    return posted;
  }

  onCapabilityFailure(kind, id, errorCode, detail = '', meta = {}) {
    if (this.closed || !kind || !id) return null;
    const suppressKey = `${kind}:${id}`;
    if (this.isSelfWriteSuppressed(suppressKey)) return null;
    try {
      if (kind === 'native_tool' && id.includes(':')) {
        const [connId, toolName] = id.split(':');
        const numeric = Number(errorCode);
        const isProtocolRejection = errorCode === 'unsupported' || [400, 404, 422].includes(numeric);
        if (isProtocolRejection) {
          this.platform.capabilityProfile?.markConnectionNativeTool?.(connId, toolName, {
            status: 'unsupported',
            ...(meta?.model ? { model: meta.model } : {}),
            evidence: 'protocol_rejected',
            error_code: String(errorCode || '400'),
          });
        }
      }
    } catch {}
    if (!this.platform.field) return null;
    const tension = this.platform.field.postTension({
      domain: 'capability',
      subject: `${kind}:${id}`,
      summary: `能力调用异常（${kind} / ${id}，错误 ${errorCode || 'unknown'}）：${String(detail || '').slice(0, 180)}`,
      visibility: 'shared_signal',
      room_id: botMaintenanceRoomId,
      owner_hint: botMaintenanceLeadId,
      evidence_refs: [{ kind: 'tool_result', id: `capfail:${kind}:${id}:${errorCode}` }],
      energy: 0.72,
      expires_in_hours: 12,
    }, { kind: 'platform', id: 'platform' });
    this.triggerFieldActivate(botMaintenanceLeadId, tension, {
      sourceKey: `capfail:${kind}:${id}`,
      fingerprint: `${errorCode}`,
      triggerType: 'capability_failure',
    });
    return tension;
  }

  onWebhookSignal(webhook, payload, event = null) {
    if (this.closed || !webhook || !this.platform.field) return null;
    const preview = typeof payload === 'string'
      ? payload.slice(0, 220)
      : JSON.stringify(payload || {}).slice(0, 220);
    const subject = `webhook:${webhook.short_id || webhook.id}`;
    // Match only tensions explicitly anchored to this webhook (never hijack unrelated watches in the same room).
    const existing = this.platform.field.listTensions({
      actor: { kind: 'user', id: 'user' },
      room_id: webhook.room_id,
    }).find(t => t.subject === subject || t.meta?.webhook_id === webhook.id);
    if (!existing && webhook.mode !== 'event') return null;

    const targetSubject = existing?.subject || subject;
    const tension = this.platform.field.postTension({
      domain: existing?.domain || 'external.watch',
      subject: targetSubject,
      summary: `收到 Webhook「${webhook.name}」信号：${preview}`,
      visibility: 'domain_private',
      room_id: webhook.room_id,
      owner_hint: webhook.bot_id || existing?.delivery_owner || existing?.owner_hint || null,
      evidence_refs: [{ kind: 'external_event', id: event?.id || `webhook:${webhook.id}:${Date.now()}` }],
      energy: 0.85,
      expires_in_hours: 24,
      meta: { webhook_id: webhook.id, webhook_name: webhook.name },
    }, { kind: 'platform', id: 'platform' });
    try {
      const sig = {
        signal_type: 'webhook_signal',
        source_id: `webhook:${webhook.short_id || webhook.id}`,
        source_type: 'webhook',
        room_id: webhook.room_id || null,
        version: event?.id || String(Date.now()),
        summary: `Webhook「${webhook.name}」信号：${preview}`,
        capability_tags: ['webhook', webhook.short_id || webhook.id, webhook.name].filter(Boolean),
      };
      this.platform.cognitionStore?.noteDiscoverySignal?.(sig);
      this.platform.attentionScheduler?.propagateSignalToDormantItems?.(sig);
    } catch {}
    return tension;
  }

  // --- Nerve B: Human Presence Transitions & Active Device Tracking ---

  isUserActivelyViewingRoom(roomId, nowMs = Date.now()) {
    if (!roomId) return false;
    for (const [id, entry] of this.activeDevices.entries()) {
      if (nowMs - entry.last_seen_at_ms > ACTIVE_DEVICE_TTL_MS) {
        this.activeDevices.delete(id);
        continue;
      }
      if (entry.visible && entry.active_room_id === roomId) return true;
    }
    return false;
  }

  isUserComposing(roomId = null, nowMs = Date.now()) {
    for (const [id, entry] of this.activeDevices.entries()) {
      if (nowMs - entry.last_seen_at_ms > ACTIVE_DEVICE_TTL_MS) {
        this.activeDevices.delete(id);
        continue;
      }
      if (!entry.composing || !entry.composing_until_ms || entry.composing_until_ms <= nowMs) continue;
      if (!roomId || entry.composing_room_id === roomId || entry.active_room_id === roomId) return true;
    }
    return false;
  }

  activeDeviceSummary(nowMs = Date.now()) {
    const list = [];
    for (const [id, entry] of this.activeDevices.entries()) {
      if (nowMs - entry.last_seen_at_ms > ACTIVE_DEVICE_TTL_MS) {
        this.activeDevices.delete(id);
        continue;
      }
      const composingActive = Boolean(entry.composing && entry.composing_until_ms && entry.composing_until_ms > nowMs);
      list.push({
        device_id: entry.device_id,
        active_room_id: entry.active_room_id,
        visible: entry.visible,
        composing: composingActive,
        ...(composingActive && entry.composing_room_id ? { composing_room_id: entry.composing_room_id } : {}),
        last_seen_at: entry.last_seen_at,
      });
    }
    return list;
  }

  recordPresenceTransition(input = {}) {
    const type = typeof input.type === 'string' ? input.type.trim() : 'heartbeat';
    const allowedTypes = new Set(['focus_return', 'idle_gap', 'room_entered', 'heartbeat', 'hidden']);
    if (!allowedTypes.has(type)) {
      reject('invalid_arguments', 'Unsupported presence transition type');
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const deviceId = typeof input.device_id === 'string' && input.device_id.trim()
      ? input.device_id.trim().slice(0, 128)
      : 'web-default';
    // Preserve explicit active_room_id: null (e.g. user is on settings/panel view, NOT viewing the previous room).
    const rawActiveRoom = Object.hasOwn(input, 'active_room_id') ? input.active_room_id : input.room_id;
    const activeRoomId = typeof rawActiveRoom === 'string' && rawActiveRoom.trim()
      ? rawActiveRoom.trim()
      : null;
    const eventRoomId = typeof input.room_id === 'string' && input.room_id.trim()
      ? input.room_id.trim()
      : activeRoomId;
    const visible = type === 'hidden' ? false : input.visible !== false;
    const prevDevice = this.activeDevices.get(deviceId);
    // Ephemeral composing signal (Section 6.3 / R10): never stores drafts, auto-expires if stop signal is lost!
    const composingInput = input.composing;
    const composing = visible && composingInput === true;
    const composingCleared = !visible || composingInput === false || (prevDevice && prevDevice.active_room_id !== activeRoomId);
    const composingState = composing
      ? { composing: true, composing_room_id: activeRoomId, composing_until_ms: nowMs + COMPOSING_TTL_MS }
      : composingCleared
        ? { composing: false, composing_room_id: null, composing_until_ms: 0 }
        : {
            composing: Boolean(prevDevice?.composing && prevDevice.composing_until_ms > nowMs),
            composing_room_id: prevDevice?.composing_room_id || null,
            composing_until_ms: prevDevice?.composing_until_ms || 0,
          };

    this.activeDevices.set(deviceId, {
      device_id: deviceId,
      active_room_id: visible ? activeRoomId : null,
      visible,
      ...composingState,
      last_seen_at_ms: nowMs,
      last_seen_at: nowIso,
    });

    if (!['focus_return', 'idle_gap', 'room_entered'].includes(type)) {
      return { ok: true, evaluated: false, composing: composingState.composing, active_devices: this.activeDevices.size };
    }
    if (this.closed || this.platform.draining || !this.platform.field) {
      return { ok: true, evaluated: false };
    }
    // Typing-yield & foreground conversation yield (Section 6.3 / R10): never interrupt while user is typing or foreground is answering!
    if (this.isUserComposing(eventRoomId, nowMs)) {
      return { ok: true, evaluated: false, yielded: true, reason: 'user_composing' };
    }
    const foregroundBusy = eventRoomId
      ? (this.platform.runtime?.roomActivities?.(eventRoomId) || []).length > 0
      : (this.platform.runtime?.activeRuns?.() || []).length > 0;
    if (foregroundBusy) {
      return { ok: true, evaluated: false, yielded: true, reason: 'foreground_active' };
    }
    const settings = this.readProactiveSettings();
    if (!settings.implicit_proactive_enabled || this.isQuietHours(nowMs)) {
      return { ok: true, evaluated: false, reason: !settings.implicit_proactive_enabled ? 'disabled' : 'quiet_hours' };
    }

    if (type === 'room_entered' && eventRoomId) {
      const lastRoomEval = this.lastRoomPresenceEvalAtMs.get(eventRoomId) || 0;
      if (nowMs - lastRoomEval < PRESENCE_EVAL_MIN_GAP_MS) {
        return { ok: true, evaluated: false, reason: 'room_throttled' };
      }
    } else if (nowMs - this.lastPresenceEvalAtMs < PRESENCE_EVAL_MIN_GAP_MS) {
      return { ok: true, evaluated: false, reason: 'throttled' };
    }

    // On focus_return: first produce ONE deduplicated Hub digest for undisplayed key results instead of waking 3 separate bots!
    if (type === 'focus_return' && this.platform.cognitionStore?.listUndisplayedResults) {
      const undisplayed = this.platform.cognitionStore.listUndisplayedResults({ user_id: 'user' })
        .filter(item => {
          if (!item || !item.result_id) return false;
          if (String(item.result_id).startsWith('digest:')) return false;
          if (eventRoomId && item.room_id === eventRoomId) return false;
          return !this.platform.cognitionStore.hasDeliveredOrDisplayed({
            user_id: 'user',
            result_id: item.result_id,
            result_revision: item.result_revision || 1,
            channel: 'summon_hub',
          });
        })
        .slice(0, 6);
      if (undisplayed.length) {
        this.lastPresenceEvalAtMs = nowMs;
        const lines = undisplayed.map((item, idx) => {
          const roomName = item.room_id ? (this.platform.store.get('rooms', item.room_id)?.name || item.room_id.slice(0, 8)) : 'Summon';
          return `${idx + 1}. [${roomName}] ${item.title || item.result_id}`;
        });
        const bundledResults = undisplayed.map(i => ({
          result_id: i.result_id,
          result_revision: i.result_revision || 1,
          room_id: i.room_id || null,
        }));
        const digestKey = bundledResults.map(i => `${i.result_id}:v${i.result_revision}`).join('|');
        const digestId = `digest:${digestKey.slice(0, 80)}`;
        const surfaced = this.platform.surfaceToSummon?.({
          kind: 'relay',
          title: `离开期间的关键进展（${undisplayed.length} 项）`,
          summary: lines.join('\n'),
          badge: '回归简报',
          sourceKey: `focus_return:${digestKey.slice(0, 64)}`,
          resultId: digestId,
          resultRevision: 1,
          bundledResults,
          respectPresence: false,
        });
        const digestMessageId = surfaced?.message?.id || null;
        if (surfaced?.surfaced && digestMessageId) {
          for (const item of undisplayed) {
            try {
              this.platform.cognitionStore.registerDeliveryResult({
                user_id: 'user',
                result_id: item.result_id,
                result_revision: item.result_revision || 1,
                room_id: item.room_id || null,
                title: item.title || '',
                channel: 'summon_hub',
                status: 'delivered',
                message_id: digestMessageId,
              });
            } catch {}
          }
          return { ok: true, evaluated: true, digest_count: undisplayed.length, message_id: digestMessageId, triggered: 0 };
        }
      }
    }

    const maxWake = type === 'focus_return' ? 1 : 2;
    const candidates = this.platform.field.listTensions({
      actor: { kind: 'user', id: 'user' },
      platform: this.platform,
    }).filter(t => {
      if (t.meta?.dream_mode || String(t.subject || '').startsWith('dream:')) return false;
      if (t.meta?.attention_surface === true || String(t.subject || '').startsWith('room:lifecycle:')) return false;
      const hasFreshEvidence = (t.evidence_version || 1) > (t.processed_evidence_version || 0);
      const hasReactivation = Array.isArray(t.pending_reactivation_signals) && t.pending_reactivation_signals.length > 0;
      const nextMs = t.next_check_at ? Date.parse(t.next_check_at) : 0;
      const dueCheck = Number.isFinite(nextMs) && nextMs > 0 && nextMs <= nowMs;
      // Only let low-energy quiet items sleep when they have NO new evidence, NO reactivation signal, and are NOT due
      if (t.effective_energy < 0.25 && !hasFreshEvidence && !hasReactivation && !dueCheck) return false;
      if (type === 'room_entered' && eventRoomId) {
        return t.room_id === eventRoomId;
      }
      return ['host.onboarding', 'personal.rhythm', 'team.reflect', 'room.work', 'capability', 'external.watch'].includes(t.domain);
    }).sort((a, b) => {
      const aUrg = ((a.pending_reactivation_signals?.length || 0) > 0 || (a.evidence_version || 1) > (a.processed_evidence_version || 0)) ? 1 : 0;
      const bUrg = ((b.pending_reactivation_signals?.length || 0) > 0 || (b.evidence_version || 1) > (b.processed_evidence_version || 0)) ? 1 : 0;
      return (bUrg - aUrg) || ((b.effective_energy || 0) - (a.effective_energy || 0));
    }).slice(0, maxWake);

    if (!candidates.length) {
      return { ok: true, evaluated: true, triggered: 0 };
    }

    if (type === 'room_entered' && activeRoomId) {
      this.lastRoomPresenceEvalAtMs.set(activeRoomId, nowMs);
    } else {
      this.lastPresenceEvalAtMs = nowMs;
    }

    let triggered = 0;
    for (const tension of candidates) {
      const targetBotId = this.resolveTargetBotForTension(tension);
      if (!targetBotId) continue;
      const queued = this.triggerFieldActivate(targetBotId, tension, {
        sourceKey: `presence:${type}:${tension.id}`,
        fingerprint: `${tension.revision}:${type}`,
        triggerType: type,
      });
      if (queued) triggered++;
    }
    return { ok: true, evaluated: true, triggered };
  }

  // --- Nerve C: Single Adaptive Breath (0 wakes when no needs_external_check tensions exist) ---

  tick() {
    if (this.closed || this.platform.draining || !this.platform.field) return;
    const nowMs = Date.now();
    if (nowMs - this.lastTickMs < TICK_MIN_INTERVAL_MS) return;
    this.lastTickMs = nowMs;

    this.platform.field.sweepExpired(nowMs);
    const due = this.platform.field.listDueExternalChecks(nowMs);
    if (!due.length) return; // Zero timers, zero wakes when no external watches exist.

    const settings = this.readProactiveSettings();
    if (!settings.implicit_proactive_enabled) return;

    let dispatched = 0;
    for (const tension of due) {
      if (dispatched >= 2) break;
      const evVer = tension.evidence_version || 1;
      const noProgressVer = tension.check_state?.no_progress_evidence_version || 0;
      const isActiveWait = tension.check_state?.wait_kind === 'active_wait';
      // New evidence resets stale no_progress_count; active_wait due re-checks are never blocked by old no_progress!
      const noProgress = (evVer > noProgressVer || isActiveWait) ? 0 : (tension.check_state?.no_progress_count || 0);
      if (noProgress >= MAX_EXTERNAL_CHECK_RETRIES) {
        // Exhausted retries on the SAME evidence version: back off to 6h until new evidence arrives or natural expiry.
        this.platform.field.updateCheckState(tension.id, {
          last_checked_at: new Date(nowMs).toISOString(),
          next_check_at: new Date(nowMs + 6 * 3_600_000).toISOString(),
          no_progress_evidence_version: evVer,
        }, nowMs);
        continue;
      }
      const targetBotId = this.resolveTargetBotForTension(tension);
      if (!targetBotId) continue;
      const nextMinutes = backoffMinutesFor(noProgress);
      this.platform.field.updateCheckState(tension.id, {
        last_checked_at: new Date(nowMs).toISOString(),
        next_check_at: new Date(nowMs + nextMinutes * 60_000).toISOString(),
        no_progress_evidence_version: evVer,
        ...(isActiveWait ? { check_outcome: 'active_wait' } : {}),
      }, nowMs);
      const ok = this.triggerFieldActivate(targetBotId, tension, {
        sourceKey: `external:${tension.id}`,
        fingerprint: `ev${evVer}:${tension.revision}:${noProgress}`,
        triggerType: isActiveWait ? 'scheduled_wait_due' : 'adaptive_breath',
      });
      if (ok) dispatched++;
    }
  }

  // --- Zero-Token Tension Producers for Unified Dream Consolidation ---

  eggBotId() {
    const egg = this.platform.manager?.eggBot?.();
    if (egg && egg.enabled !== false && !egg.archivedAt) return egg.id;
    return null;
  }

  postDreamTension({ mode, roomId = null, summary, evidenceRefs = [], energy = 0.7, delayMs = 0, meta = {}, preserveExistingSchedule = false }) {
    if (this.closed || !this.platform.field) return null;
    if (!['digest', 'consolidate', 'promote'].includes(mode)) return null;
    const nowMs = Date.now();
    const roomShort = roomId ? String(roomId).slice(0, 8) : 'global';
    const subject = mode === 'promote' ? 'dream:promote:global' : `dream:${mode}:${roomShort}`;
    const targetRoomId = mode === 'promote' ? null : roomId;

    const existing = this.platform.field.listTensions({
      actor: { kind: 'user', id: 'user' },
      platform: this.platform,
      domain: 'team.reflect',
      tension_type: 'cognitive',
    }).find(t => t.subject === subject && (t.room_id || null) === (targetRoomId || null));

    const shouldSetNextCheck = delayMs > 0 && !(preserveExistingSchedule && existing);
    const nextCheckAt = shouldSetNextCheck ? new Date(nowMs + delayMs).toISOString() : undefined;
    return this.platform.field.postTension({
      domain: 'team.reflect',
      tension_type: 'cognitive',
      subject,
      summary: summary || `后台记忆整理张力（${mode}）`,
      // Keep ALL dream tensions domain_private (readable by platform/user/Summon lead only, never broadcast to sibling domain bots)
      visibility: 'domain_private',
      room_id: targetRoomId,
      evidence_refs: evidenceRefs,
      energy,
      expires_in_hours: mode === 'promote' ? 168 : 72,
      ...(nextCheckAt !== undefined ? { next_check_at: nextCheckAt } : {}),
      meta: {
        dream_mode: mode,
        ...(roomId ? { source_room_id: roomId } : {}),
        ...meta,
      },
      now_ms: nowMs,
    }, { kind: 'platform', id: 'platform' });
  }

  noteRoomMemorySoftWatermark(roomId, { chars = 0, entryCount = 0, mtimeMs = 0, fromScan = false } = {}) {
    if (this.closed || !roomId || !this.platform.field) return null;
    const nowMs = Date.now();
    const roomShort = String(roomId).slice(0, 8);
    const subject = `dream:consolidate:${roomShort}`;
    const existing = this.platform.field.listTensions({
      actor: { kind: 'user', id: 'user' },
      platform: this.platform,
      domain: 'team.reflect',
      tension_type: 'cognitive',
    }).find(t => t.subject === subject && (t.room_id || null) === roomId);

    // Prevent periodic scans from repeatedly pushing next_check_at forward on unchanged files!
    if (existing) {
      if (fromScan) return existing;
      if (mtimeMs > 0 && Number(existing.meta?.memory_mtime_ms || 0) === mtimeMs) return existing;
    }

    const roomName = this.platform.store.get('rooms', roomId)?.name || roomShort;
    const evTag = mtimeMs > 0 ? Math.floor(mtimeMs) : Math.floor(nowMs / (10 * 60_000));
    return this.postDreamTension({
      mode: 'consolidate',
      roomId,
      summary: `群「${roomName}」项目活规矩板已达软整理水位（${chars} 字 / ${entryCount} 条），待群静默后执行无损整板整理与详略下沉。`,
      evidenceRefs: [{ kind: 'external_event', id: `mem_soft:${roomShort}:${evTag}`, at: new Date(nowMs).toISOString() }],
      energy: 0.68,
      delayMs: CONSOLIDATE_SILENCE_BUFFER_MS,
      preserveExistingSchedule: fromScan,
      meta: {
        trigger_reason: 'memory_soft_watermark',
        memory_chars: chars,
        memory_entries: entryCount,
        ...(mtimeMs > 0 ? { memory_mtime_ms: mtimeMs } : {}),
      },
    });
  }

  notePromotionCandidates(candidates = [], { roomId = null, reason = 'consolidate_candidates', evidenceRefs = [] } = {}) {
    if (this.closed || !this.platform.field) return null;
    const cleanIncoming = (Array.isArray(candidates) ? candidates : [])
      .filter(c => c && typeof c === 'object' && (c.summary || c.topic))
      .map(c => ({
        topic: String(c.topic || '').trim().slice(0, 60),
        category: ['host_experience', 'knowledge', 'policy_idea'].includes(c.category) ? c.category : 'host_experience',
        summary: String(c.summary || '').replace(/\s+/g, ' ').trim().slice(0, 320),
        rationale: String(c.rationale || '').replace(/\s+/g, ' ').trim().slice(0, 240),
        capability_tags: Array.isArray(c.capability_tags) ? c.capability_tags.map(t => String(t).trim()).filter(Boolean).slice(0, 8) : [],
        source_room_id: roomId || c.source_room_id || null,
        observed_at: new Date().toISOString(),
      }))
      .filter(c => c.summary);
    if (!cleanIncoming.length && !evidenceRefs.length) return null;

    const existing = this.platform.field.listTensions({
      actor: { kind: 'user', id: 'user' },
      platform: this.platform,
      domain: 'team.reflect',
      tension_type: 'cognitive',
    }).find(t => t.subject === 'dream:promote:global');

    const mergedMap = new Map();
    for (const prev of (Array.isArray(existing?.meta?.promotion_candidates) ? existing.meta.promotion_candidates : [])) {
      const k = `${prev.topic || ''}|${String(prev.summary || '').slice(0, 60).toLowerCase()}`;
      if (k !== '|') mergedMap.set(k, prev);
    }
    for (const next of cleanIncoming) {
      const k = `${next.topic || ''}|${next.summary.slice(0, 60).toLowerCase()}`;
      mergedMap.set(k, next);
    }
    const mergedCandidates = [...mergedMap.values()].slice(-24);
    const nowIso = new Date().toISOString();
    const refs = evidenceRefs.length
      ? evidenceRefs
      : [{ kind: 'external_event', id: `promote_cand:${String(roomId || 'global').slice(0, 8)}:${Date.now().toString(36)}`, at: nowIso }];

    return this.postDreamTension({
      mode: 'promote',
      roomId: null,
      summary: `跨群知识晋升候选已累计 ${mergedCandidates.length} 条（触发来源：${reason}），待系统静默且配额充裕时对照全局经验与知识库晋升/修订。`,
      evidenceRefs: refs,
      energy: 0.72,
      delayMs: PROMOTE_SILENCE_BUFFER_MS,
      meta: {
        trigger_reason: reason,
        promotion_candidates: mergedCandidates,
      },
    });
  }

  noteTaskDelivered(task) {
    if (this.closed || !task?.id || !task.room_id || !this.platform.field) return;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    // Register completed key task in versioned delivery ledger so focus_return digest knows whether the user has seen it!
    try {
      const viewingSource = this.isUserActivelyViewingRoom(task.room_id);
      this.platform.cognitionStore?.registerDeliveryResult?.({
        user_id: 'user',
        result_id: `task:${task.id}`,
        result_revision: task.goal_revision || 1,
        room_id: task.room_id,
        task_id: task.id,
        goal_revision: task.goal_revision || 1,
        title: String(task.title || '').slice(0, 120),
        channel: 'source_room',
        status: viewingSource ? 'displayed' : 'delivered',
      });
    } catch {}

    const workCase = this.platform.cognitionStore?.getWorkCase?.(task.id) || null;
    const createdMs = Date.parse(task.created_at || workCase?.created_at || 0) || nowMs;
    const elapsedMs = Math.max(0, nowMs - createdMs);
    const hasHeavySession = Boolean(
      (workCase?.turns || []).some(t => t?.engine && t.engine !== 'exec')
      || (workCase?.session_ids || []).length > 0
      || (task.sessions || []).length > 0,
    );
    const stepCount = Array.isArray(task.steps) ? task.steps.length : 0;
    const repairCount = Number(workCase?.repair_count) || 0;
    const hasExplicitCorrection = Boolean(
      (workCase?.user_feedback || []).some(f => f?.polarity === 'correction' || f?.polarity === 'negative'),
    );
    const isSubstantive = hasHeavySession || elapsedMs >= SUBSTANTIVE_TASK_MIN_MS || stepCount >= 2 || repairCount >= 1 || hasExplicitCorrection;

    if (isSubstantive) {
      const roomName = this.platform.store.get('rooms', task.room_id)?.name || String(task.room_id).slice(0, 8);
      this.postDreamTension({
        mode: 'consolidate',
        roomId: task.room_id,
        summary: `群「${roomName}」实质任务「${String(task.title || task.id).slice(0, 60)}」已结案，待群静默 2 分钟后执行结案深梦整板整理与经验提炼。`,
        evidenceRefs: [{ kind: 'tool_result', id: `task:${task.id}`, at: nowIso }],
        energy: 0.78,
        delayMs: CONSOLIDATE_SILENCE_BUFFER_MS,
        meta: {
          trigger_reason: 'task_completed',
          task_id: task.id,
          task_title: String(task.title || '').slice(0, 80),
          repair_count: repairCount,
          explicit_correction: hasExplicitCorrection,
        },
      });
    }

    if (hasExplicitCorrection || repairCount >= 3) {
      const candidate = {
        topic: `task-${String(task.id).slice(0, 8)}`,
        category: 'host_experience',
        summary: `任务「${String(task.title || task.id)}」出现${hasExplicitCorrection ? '用户显式纠偏' : `高返修(${repairCount}次)`}，请核查其中是否沉淀出跨项目通用避坑或原则。`,
        rationale: `work_case:${workCase?.id || task.id} repair_count=${repairCount} explicit_correction=${hasExplicitCorrection}`,
        capability_tags: Array.isArray(workCase?.capability_tags) ? workCase.capability_tags : [],
        source_room_id: task.room_id,
      };
      this.notePromotionCandidates([candidate], {
        roomId: task.room_id,
        reason: hasExplicitCorrection ? 'explicit_correction' : 'high_rework',
        evidenceRefs: [{ kind: 'tool_result', id: `task:${task.id}:promote`, at: nowIso }],
      });
    }
    // Always record task delivery (including clean single successes!) for L4 open-ended discovery & reactivation
    try {
      const sig = {
        signal_type: 'task_delivered',
        source_id: `task:${task.id}`,
        source_type: 'work_case',
        room_id: task.room_id,
        version: `g${task.goal_revision || 1}`,
        summary: `任务「${String(task.title || task.id)}」已交付（返修 ${repairCount} 次${hasExplicitCorrection ? '，含用户纠偏' : ''}）`,
        capability_tags: Array.isArray(workCase?.capability_tags) ? workCase.capability_tags : [],
        observed_at: nowIso,
      };
      this.platform.cognitionStore?.noteDiscoverySignal?.(sig);
      if (sig.capability_tags.length) {
        this.platform.attentionScheduler?.propagateSignalToDormantItems?.(sig, nowMs);
      }
    } catch {}
  }

  // --- Dispatching field.activate onto Lane 2 (guarded by autonomous-wake-guard) ---

  resolveTargetBotForTension(tension, { excludeBotId = null } = {}) {
    const usable = id => {
      if (!id || id === 'user' || (excludeBotId && id === excludeBotId)) return null;
      const bot = this.platform.store.get('platform-bots', id);
      if (!bot || bot.enabled === false || bot.archivedAt) return null;
      if (!this.platform.canUseModel({ kind: 'bot', id: bot.id }, this.platform.botModelConnectionId(bot))) return null;
      return bot.id;
    };
    if (tension.delivery_owner) {
      const owner = usable(tension.delivery_owner);
      if (owner) return owner;
    }
    if (tension.owner_hint) {
      const hinted = usable(tension.owner_hint);
      if (hinted) return hinted;
    }
    if (tension.domain === 'host.onboarding' || tension.domain === 'capability') {
      const lead = usable(botMaintenanceLeadId);
      if (lead) return lead;
    }
    if (tension.room_id) {
      const room = this.platform.store.get('rooms', tension.room_id);
      if (room && !room.archivedAt) {
        const lead = usable(room.lead_bot_id);
        if (lead) return lead;
        for (const m of (room.members || [])) {
          const picked = usable(m);
          if (picked) return picked;
        }
      }
    }
    if (tension.domain === 'team.reflect') {
      const lead = usable(botMaintenanceLeadId);
      if (lead) return lead;
    }
    return usable(botMaintenanceLeadId);
  }

  triggerFieldActivate(botId, tension, { sourceKey, fingerprint = '', triggerType = 'field', bypassGuard = false, extraEventFields = null } = {}) {
    if (!botId || !tension || this.closed || this.platform.draining) return false;
    const bot = this.platform.store.get('platform-bots', botId);
    if (!bot || bot.enabled === false || bot.archivedAt) return false;
    if (!this.platform.canUseModel({ kind: 'bot', id: bot.id }, this.platform.botModelConnectionId(bot))) return false;

    const settings = this.readProactiveSettings();
    if (!bypassGuard && !settings.implicit_proactive_enabled) return false;
    if (!bypassGuard && tension.room_id) {
      const targetRoom = this.platform.store.get('rooms', tension.room_id);
      const policy = targetRoom?.initiative_policy || (targetRoom?.id === 'summon-hub' ? 'ambient' : 'important_only');
      if (policy === 'off') return false;
    }
    const sKey = sourceKey || `tension:${tension.id}`;
    if (!bypassGuard && this.platform.deliveries?.checkAutonomousWakeGuard) {
      const userLimits = settings.user_configured_limits || {};
      const guard = this.platform.deliveries.checkAutonomousWakeGuard(botId, sKey, fingerprint, {
        mode: 'glance',
        limits: {
          ...(userLimits.hourly_glance_limit != null ? { hourlyGlanceLimit: userLimits.hourly_glance_limit } : {}),
          ...(userLimits.hourly_private_main_limit != null ? { hourlyPrivateMainLimit: userLimits.hourly_private_main_limit } : {}),
        },
      });
      if (!guard.allowed) return false;
      this.platform.deliveries.recordAutonomousWake(botId, sKey, fingerprint, { mode: 'glance' });
    }

    const nowIso = new Date().toISOString();
    const space = tension.room_id && this.platform.roomMembers(tension.room_id).includes(botId)
      ? { kind: 'room', id: tension.room_id }
      : { kind: 'bot', id: botId };

    const safeExtras = extraEventFields && typeof extraEventFields === 'object' && !Array.isArray(extraEventFields)
      ? extraEventFields
      : {};
    const event = this.platform.store.save('platform-events', {
      ...safeExtras,
      id: keyOf('field.activate', tension.id, botId, randomUUID().slice(0, 8)),
      kind: 'event',
      type: 'field.activate',
      author: { kind: 'platform', id: 'platform' },
      bot_id: botId,
      space,
      ...(tension.room_id ? { roomId: tension.room_id } : {}),
      time: nowIso,
      tension_id: tension.id,
      tension_domain: tension.domain,
      tension_subject: tension.subject,
      trigger_type: triggerType,
      source_key: sKey,
      fingerprint,
    });
    this.platform.deliveries.enqueue(
      botId,
      event,
      [{ id: keyOf('field_activate', tension.id), revision: tension.revision || 1, kind: 'field_activate' }],
      [],
    );
    this.platform.runtime?.wake?.();
    return true;
  }
}
