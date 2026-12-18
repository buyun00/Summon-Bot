import { randomUUID } from 'node:crypto';
import { existsSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { botMaintenanceLeadId, botMaintenanceRoomId, eggbotRole } from '../bot-management/roles.mjs';
import { expandHomePath } from '../engines/service.mjs';
import { backoffMinutesFor, effectiveEnergy } from './attention-field.mjs';
import { keyOf, reject } from './contract.mjs';

const SETTINGS_KEY = 'proactive-settings';
const COUNTERS_KEY = 'reflection-counters';
const DEBOUNCE_MS = 3_000;
const DEFAULT_SUPPRESS_TTL_MS = 15_000;
const TICK_MIN_INTERVAL_MS = 15_000;
const PRESENCE_EVAL_MIN_GAP_MS = 20 * 60_000;
const ACTIVE_DEVICE_TTL_MS = 60_000;
const COMPOSING_TTL_MS = 12_000;
const ROOM_SUBJECT_COOLDOWN_MS = 60 * 60_000;
const MAX_EXTERNAL_CHECK_RETRIES = 5;
const TASK_REFLECT_THRESHOLD = 3;
const MEMORY_REFLECT_INTERVAL_MS = 24 * 60 * 60_000;

const DEFAULT_PROACTIVE_SETTINGS = Object.freeze({
  implicit_proactive_enabled: true,
  l4_shadow_enabled: false,
  quiet_hours: {
    enabled: false,
    start: '23:00',
    end: '08:00',
    timezone: 'Asia/Shanghai',
  },
  hourly_glance_limit: 20,
  hourly_private_main_limit: 6,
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
    return {
      implicit_proactive_enabled: saved.implicit_proactive_enabled !== false,
      l4_shadow_enabled: saved.l4_shadow_enabled === true,
      quiet_hours: {
        enabled: qh.enabled === true,
        start: parseClockMinutes(qh.start) != null ? String(qh.start).trim() : DEFAULT_PROACTIVE_SETTINGS.quiet_hours.start,
        end: parseClockMinutes(qh.end) != null ? String(qh.end).trim() : DEFAULT_PROACTIVE_SETTINGS.quiet_hours.end,
        timezone: typeof qh.timezone === 'string' && qh.timezone.trim() ? qh.timezone.trim() : DEFAULT_PROACTIVE_SETTINGS.quiet_hours.timezone,
      },
      hourly_glance_limit: Number.isSafeInteger(saved.hourly_glance_limit) && saved.hourly_glance_limit >= 1
        ? saved.hourly_glance_limit : DEFAULT_PROACTIVE_SETTINGS.hourly_glance_limit,
      hourly_private_main_limit: Number.isSafeInteger(saved.hourly_private_main_limit) && saved.hourly_private_main_limit >= 1
        ? saved.hourly_private_main_limit : DEFAULT_PROACTIVE_SETTINGS.hourly_private_main_limit,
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
    const clampLimit = (val, fallback, max) => {
      if (val === undefined) return fallback;
      const n = Math.round(Number(val));
      if (!Number.isFinite(n) || n < 1 || n > max) reject('invalid_arguments', `频控上限必须在 1 至 ${max} 之间`);
      return n;
    };
    const saved = this.platform.store.save('platform-settings', {
      id: SETTINGS_KEY,
      implicit_proactive_enabled: input.implicit_proactive_enabled !== undefined
        ? Boolean(input.implicit_proactive_enabled)
        : current.implicit_proactive_enabled,
      l4_shadow_enabled: input.l4_shadow_enabled !== undefined
        ? Boolean(input.l4_shadow_enabled)
        : current.l4_shadow_enabled,
      quiet_hours: nextQh,
      hourly_glance_limit: clampLimit(input.hourly_glance_limit, current.hourly_glance_limit, 200),
      hourly_private_main_limit: clampLimit(input.hourly_private_main_limit, current.hourly_private_main_limit, 60),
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
    return tension;
  }

  onConnectionChanged(connectionId, { reason = 'updated' } = {}) {
    if (this.closed || !connectionId) return null;
    this.suppressSelfWrite(`connection:${connectionId}`, 15_000);
    try { this.platform.capabilityProfile?.refreshConnections?.({ write: true }); } catch {}
    return { connection_id: connectionId, reason };
  }

  onCapabilityFailure(kind, id, errorCode, detail = '') {
    if (this.closed || !kind || !id) return null;
    const suppressKey = `${kind}:${id}`;
    if (this.isSelfWriteSuppressed(suppressKey)) return null;
    try {
      if (kind === 'native_tool' && id.includes(':')) {
        const [connId, toolName] = id.split(':');
        this.platform.capabilityProfile?.markConnectionNativeTool?.(connId, toolName, {
          status: 'unsupported',
          error_code: String(errorCode || '400'),
        });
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
      if (t.effective_energy < 0.25) return false;
      if (type === 'room_entered' && eventRoomId) {
        return t.room_id === eventRoomId;
      }
      return ['host.onboarding', 'personal.rhythm', 'team.reflect', 'room.work', 'capability'].includes(t.domain);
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
      const noProgress = tension.check_state?.no_progress_count || 0;
      if (noProgress >= MAX_EXTERNAL_CHECK_RETRIES) {
        // Exhausted retries: back off to 6h until natural expiry, never loop.
        this.platform.field.updateCheckState(tension.id, {
          last_checked_at: new Date(nowMs).toISOString(),
          next_check_at: new Date(nowMs + 6 * 3_600_000).toISOString(),
        });
        continue;
      }
      const targetBotId = this.resolveTargetBotForTension(tension);
      if (!targetBotId) continue;
      const nextMinutes = backoffMinutesFor(noProgress);
      this.platform.field.updateCheckState(tension.id, {
        last_checked_at: new Date(nowMs).toISOString(),
        next_check_at: new Date(nowMs + nextMinutes * 60_000).toISOString(),
      });
      const ok = this.triggerFieldActivate(targetBotId, tension, {
        sourceKey: `external:${tension.id}`,
        fingerprint: `${tension.revision}:${noProgress}`,
        triggerType: 'adaptive_breath',
      });
      if (ok) dispatched++;
    }
  }

  // --- Activity-Driven Reflection (zero idle timers) ---

  readReflectionCounters() {
    const stored = this.platform.store.get('platform-settings', COUNTERS_KEY);
    return {
      id: COUNTERS_KEY,
      room_deliveries: stored?.room_deliveries && typeof stored.room_deliveries === 'object' ? { ...stored.room_deliveries } : {},
      last_platform_reflect_at: stored?.last_platform_reflect_at || null,
    };
  }

  eggBotId() {
    const egg = this.platform.manager?.eggBot?.();
    if (egg && egg.enabled !== false && !egg.archivedAt) return egg.id;
    return null;
  }

  noteTaskDelivered(task) {
    if (this.closed || !task?.id || !task.room_id || !this.platform.field) return;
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
    const counters = this.readReflectionCounters();
    const bucket = counters.room_deliveries[task.room_id] || { count: 0, items: [] };
    const items = Array.isArray(bucket.items) ? [...bucket.items] : [];
    if (items.some(i => i.task_id === task.id)) return;
    const nowIso = new Date().toISOString();
    items.push({
      task_id: task.id,
      title: String(task.title || '').slice(0, 80),
      at: nowIso,
    });
    const nextCount = items.length;
    if (nextCount < TASK_REFLECT_THRESHOLD) {
      counters.room_deliveries[task.room_id] = { count: nextCount, items };
      this.platform.store.save('platform-settings', counters);
      return;
    }

    counters.room_deliveries[task.room_id] = { count: 0, items: [] };
    this.platform.store.save('platform-settings', counters);

    // P2: Route team reflection directly to Summon SuperBot instead of standalone EggBot.
    const targetBotId = botMaintenanceLeadId;
    const roomName = this.platform.store.get('rooms', task.room_id)?.name || task.room_id;
    const summaryList = items.map(i => `「${i.title}」(${i.task_id.slice(0, 8)})`).join('、');
    const roomShort = String(task.room_id).slice(0, 8);
    const tension = this.platform.field.postTension({
      domain: 'team.reflect',
      subject: `reflect:room:${roomShort}`,
      summary: `群「${roomName}」刚累计完成 ${items.length} 次真实任务交付：${summaryList}。请静默复盘近期执行轨迹，按决策权直接分类落地：(1) 单项目基线/口径/避坑请直接调 record_memory({ scope: "room", room: "${roomName}", topic, section, text }) 原地覆盖写入该项目活规矩板（长手册用 save_file 原地合并进 knowledge/projects/<slug>/，严禁按轮次新建流水文件），无需用户审批，严禁为此发 record_idea；(2) 跨群本机工具/环境实操避坑或用户长期取向，调 record_memory({ scope: "host_experience", topic, section, text }) 写入 host-experience.md；(3) 仅当确需用户拍板新建/停用长期专员、拆分独立群或改动付费/红线策略时，才调用 record_idea 递交决策卡，否则静默结案。`,
      visibility: 'domain_private',
      room_id: task.room_id,
      owner_hint: targetBotId,
      evidence_refs: items.map(i => ({ kind: 'tool_result', id: `task:${i.task_id}`, at: i.at })),
      energy: 0.65,
      expires_in_hours: 72,
      meta: { reflection_kind: 'task_deliveries', delivered_tasks: items },
    }, { kind: 'platform', id: 'platform' });

    this.triggerFieldActivate(targetBotId, tension, {
      sourceKey: `reflect:room:${task.room_id}`,
      fingerprint: items.map(i => i.task_id).join(','),
      triggerType: 'activity_reflect_tasks',
    });
  }

  noteMemoryConsolidated(roomId, summaryMeta = {}) {
    if (this.closed || !roomId || !this.platform.field) return;
    const counters = this.readReflectionCounters();
    const nowMs = Date.now();
    const lastMs = Date.parse(counters.last_platform_reflect_at || 0) || 0;
    if (lastMs && nowMs - lastMs < MEMORY_REFLECT_INTERVAL_MS) return;

    const nowIso = new Date(nowMs).toISOString();
    counters.last_platform_reflect_at = nowIso;
    this.platform.store.save('platform-settings', counters);

    // P2: Route team reflection directly to Summon SuperBot instead of standalone EggBot.
    const targetBotId = botMaintenanceLeadId;
    const roomName = this.platform.store.get('rooms', roomId)?.name || roomId;
    const parts = [`群「${roomName}」刚完成新一轮记忆沉淀`];
    if (summaryMeta.updatedProjectMemory) parts.push('更新了项目活规矩板');
    if (summaryMeta.updatedHostProfile) parts.push('更新了 host-profile.md');
    if (summaryMeta.updatedHostExperience) parts.push('更新了 host-experience.md');
    if (summaryMeta.updatedKnowledgePaths?.length) parts.push(`更新了共享知识 ${summaryMeta.updatedKnowledgePaths.join('、')}`);

    const tension = this.platform.field.postTension({
      domain: 'team.reflect',
      subject: 'reflect:platform:memory',
      summary: `${parts.join('，')}。请以全平台视角静默复盘：单项目规矩与避坑调 record_memory({ scope: "room", room: "${roomName}", topic, section, text }) 写入对应群项目活规矩板；跨项目工具/环境实操避坑调 record_memory({ scope: "host_experience", topic, section, text }) 原地槽位覆写 host-experience.md；无需用户审批、不要发 record_idea；仅在确需用户拍板新建/停用长期专员、拆分独立群或改动账号/红线策略时，才调用 record_idea 递交决策卡。`,
      visibility: 'shared_signal',
      room_id: roomId,
      owner_hint: targetBotId,
      evidence_refs: [{ kind: 'external_event', id: `dream:${String(roomId).slice(0, 8)}:${String(summaryMeta.through || nowMs).slice(0, 8)}`, at: nowIso }],
      energy: 0.6,
      expires_in_hours: 48,
      meta: { reflection_kind: 'memory_consolidated', room_short_id: String(roomId).slice(0, 8), room_name: roomName, ...summaryMeta },
    }, { kind: 'platform', id: 'platform' });

    this.triggerFieldActivate(targetBotId, tension, {
      sourceKey: 'reflect:platform:memory',
      fingerprint: `${roomId}:${summaryMeta.through || nowIso.slice(0, 10)}`,
      triggerType: 'activity_reflect_memory',
    });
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
    if (tension.domain === 'team.reflect') {
      const lead = usable(botMaintenanceLeadId);
      if (lead) return lead;
    }
    if (tension.domain === 'host.onboarding' || tension.domain === 'capability') {
      const lead = usable(botMaintenanceLeadId);
      if (lead) return lead;
    }
    if (tension.room_id) {
      const room = this.platform.store.get('rooms', tension.room_id);
      if (room && !room.archivedAt) {
        // Prefer a specialist member whose public_duty/name matches the tension (0-token keyword/bigram score).
        const haystack = `${tension.summary || ''} ${tension.subject || ''} ${tension.deliverable || ''} ${tension.check_hint || ''}`.toLowerCase();
        const extractTerms = text => {
          const clean = String(text || '').toLowerCase();
          const latin = clean.match(/[a-z0-9][a-z0-9_-]{1,}/g) || [];
          const cjkSeqs = clean.match(/[\u4e00-\u9fff]{2,}/g) || [];
          const cjkBigrams = [];
          for (const seq of cjkSeqs) {
            for (let i = 0; i < seq.length - 1; i++) cjkBigrams.push(seq.slice(i, i + 2));
          }
          return [...new Set([...latin, ...cjkBigrams])];
        };
        let bestSpecialist = null;
        let bestScore = 0;
        for (const memberId of (room.members || [])) {
          const picked = usable(memberId);
          if (!picked) continue;
          const bot = this.platform.store.get('platform-bots', picked);
          const roleId = bot?.built_in_role?.id || null;
          if (roleId === 'eggbot' || roleId === 'group-lead' || roleId === 'tool-onboarding' || picked === room.lead_bot_id) continue;
          const terms = extractTerms(`${bot.name || ''} ${bot.public_duty || ''}`);
          let score = 0;
          for (const term of terms) {
            if (term.length >= 2 && haystack.includes(term)) score += term.length >= 3 ? 2 : 1;
          }
          if (score > bestScore) {
            bestScore = score;
            bestSpecialist = picked;
          }
        }
        if (bestSpecialist && bestScore >= 2) return bestSpecialist;

        const lead = usable(room.lead_bot_id);
        if (lead) return lead;
        for (const m of (room.members || [])) {
          const picked = usable(m);
          if (picked) return picked;
        }
      }
    }
    return usable(botMaintenanceLeadId);
  }

  triggerFieldActivate(botId, tension, { sourceKey, fingerprint = '', triggerType = 'field', bypassGuard = false } = {}) {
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
      const guard = this.platform.deliveries.checkAutonomousWakeGuard(botId, sKey, fingerprint, {
        mode: 'glance',
        limits: {
          hourlyGlanceLimit: settings.hourly_glance_limit,
          hourlyPrivateMainLimit: settings.hourly_private_main_limit,
        },
      });
      if (!guard.allowed) return false;
      this.platform.deliveries.recordAutonomousWake(botId, sKey, fingerprint, { mode: 'glance' });
    }

    const nowIso = new Date().toISOString();
    const space = tension.room_id && this.platform.roomMembers(tension.room_id).includes(botId)
      ? { kind: 'room', id: tension.room_id }
      : { kind: 'bot', id: botId };

    const event = this.platform.store.save('platform-events', {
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
