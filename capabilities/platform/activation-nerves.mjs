import { randomUUID } from 'node:crypto';
import { existsSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { botMaintenanceLeadId, botMaintenanceRoomId } from '../bot-management/roles.mjs';
import { expandHomePath } from '../engines/service.mjs';
import { backoffMinutesFor } from './attention-field.mjs';
import { keyOf } from './contract.mjs';
import { readProactiveSettings, writeProactiveSettings, isQuietHours, canSendProactiveRoomMessage, noteProactiveRoomMessageSent } from './activation-settings.mjs';
import { onHostInitialized, onEngineChanged, onConnectionChanged, onQuotaUsageUpdated, onAcceleratedRoomUserMessage, onCapabilityFailure, onWebhookSignal } from './activation-signals.mjs';
import { isUserActivelyViewingRoom, isUserComposing, activeDeviceSummary, recordPresenceTransition } from './activation-presence.mjs';
import { postDreamTension, noteRoomMemorySoftWatermark, notePromotionCandidates, noteTaskDelivered } from './activation-dreams.mjs';

const DEBOUNCE_MS = 3_000;
const DEFAULT_SUPPRESS_TTL_MS = 15_000;
const TICK_MIN_INTERVAL_MS = 15_000;

const MAX_EXTERNAL_CHECK_RETRIES = 5;

function normalizeKey(value) {
  return String(value || '').replace(/\\/g, '/').trim().toLowerCase();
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

  readProactiveSettings() {
    return readProactiveSettings(this);
  }

  writeProactiveSettings(input) {
    return writeProactiveSettings(this, input);
  }

  isQuietHours(nowMs) {
    return isQuietHours(this, nowMs);
  }

  canSendProactiveRoomMessage(roomId, tension, nowMs) {
    return canSendProactiveRoomMessage(this, roomId, tension, nowMs);
  }

  noteProactiveRoomMessageSent(roomId, subject) {
    return noteProactiveRoomMessageSent(this, roomId, subject);
  }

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

  onHostInitialized(options) {
    return onHostInitialized(this, options);
  }

  onEngineChanged(engineId, options) {
    return onEngineChanged(this, engineId, options);
  }

  onConnectionChanged(connectionId, options) {
    return onConnectionChanged(this, connectionId, options);
  }

  onQuotaUsageUpdated() {
    return onQuotaUsageUpdated(this);
  }

  onAcceleratedRoomUserMessage(roomId, message) {
    return onAcceleratedRoomUserMessage(this, roomId, message);
  }

  onCapabilityFailure(kind, id, errorCode, detail, meta) {
    return onCapabilityFailure(this, kind, id, errorCode, detail, meta);
  }

  onWebhookSignal(webhook, payload, event) {
    return onWebhookSignal(this, webhook, payload, event);
  }

  isUserActivelyViewingRoom(roomId, nowMs) {
    return isUserActivelyViewingRoom(this.activeDevices, roomId, nowMs);
  }

  isUserComposing(roomId, nowMs) {
    return isUserComposing(this.activeDevices, roomId, nowMs);
  }

  activeDeviceSummary(nowMs) {
    return activeDeviceSummary(this.activeDevices, nowMs);
  }

  recordPresenceTransition(input) {
    return recordPresenceTransition(this, input);
  }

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

  eggBotId() {
    const egg = this.platform.manager?.eggBot?.();
    if (egg && egg.enabled !== false && !egg.archivedAt) return egg.id;
    return null;
  }

  postDreamTension(options) {
    return postDreamTension(this, options);
  }

  noteRoomMemorySoftWatermark(roomId, options) {
    return noteRoomMemorySoftWatermark(this, roomId, options);
  }

  notePromotionCandidates(candidates, options) {
    return notePromotionCandidates(this, candidates, options);
  }

  noteTaskDelivered(task) {
    return noteTaskDelivered(this, task);
  }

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
