import { keyOf, reject } from './contract.mjs';

const SETTINGS_KEY = 'proactive-settings';

const ROOM_SUBJECT_COOLDOWN_MS = 60 * 60_000;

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

export function readProactiveSettings(nerves) {
  const saved = nerves.platform.store.get('platform-settings', SETTINGS_KEY) || {};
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

export function writeProactiveSettings(nerves, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    reject('invalid_arguments', '主动设置参数格式无效');
  }
  const current = nerves.readProactiveSettings();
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

  const saved = nerves.platform.store.save('platform-settings', {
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
  nerves.platform.emit('field', { action: 'proactive_settings' });
  return nerves.readProactiveSettings(saved);
}

export function isQuietHours(nerves, nowMs = Date.now()) {
  const settings = nerves.readProactiveSettings();
  if (!settings.quiet_hours.enabled) return false;
  const start = parseClockMinutes(settings.quiet_hours.start);
  const end = parseClockMinutes(settings.quiet_hours.end);
  if (start == null || end == null || start === end) return false;
  const cur = currentClockMinutes(nowMs, settings.quiet_hours.timezone);
  return start < end ? (cur >= start && cur < end) : (cur >= start || cur < end);
}

export function canSendProactiveRoomMessage(nerves, roomId, tension = null, nowMs = Date.now()) {
  if (!roomId) return { allowed: false, reason: 'missing_room', downgrade: 'idea' };
  const room = nerves.platform.store.get('rooms', roomId);
  if (!room || room.archivedAt) return { allowed: false, reason: 'room_unavailable', downgrade: 'defer' };
  // Initial onboarding welcome is user-initiated setup landing, always allowed.
  if (tension?.domain === 'host.onboarding') return { allowed: true };
  const settings = nerves.readProactiveSettings();
  if (!settings.implicit_proactive_enabled) {
    return { allowed: false, reason: 'implicit_proactive_disabled', downgrade: 'idea' };
  }
  const policy = room.initiative_policy || (room.id === 'summon-hub' ? 'ambient' : 'important_only');
  if (policy === 'off') {
    return { allowed: false, reason: 'room_initiative_off', downgrade: 'idea' };
  }
  if (nerves.isQuietHours(nowMs)) {
    return { allowed: false, reason: 'quiet_hours', downgrade: 'defer' };
  }
  if (tension?.subject) {
    const nudgeKey = keyOf(roomId, tension.subject);
    const last = nerves.roomSubjectLastNudge.get(nudgeKey) || 0;
    if (nowMs - last < ROOM_SUBJECT_COOLDOWN_MS) {
      return { allowed: false, reason: 'subject_cooldown', downgrade: 'defer' };
    }
  }
  return { allowed: true, initiative_policy: policy };
}

export function noteProactiveRoomMessageSent(nerves, roomId, subject) {
  if (!roomId || !subject) return;
  nerves.roomSubjectLastNudge.set(keyOf(roomId, subject), Date.now());
}
