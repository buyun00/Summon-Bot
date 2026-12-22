export const IDLE_THRESHOLD_MS = 20 * 60_000;
export const IDLE_MIN_MESSAGES = 12;
export const IDLE_MIN_TOKENS = 10_000;
export const BUSY_SOFT_WATERMARK_TOKENS = 45_000;
export const KEEP_LIVE_TAIL_MESSAGES = 15;
export const MAX_DREAM_CHUNK_TOKENS = 120_000;
export const MAX_CONSOLIDATE_MSG_TOKENS = 32_000;
export const MAX_SINGLE_DETAILS_INLINE_CHARS = 24_000;
export const RETRY_BACKOFF_MS = 5 * 60_000;
export const DIRECT_ROOM_MIN_MESSAGES = 12;
export const PLATFORM_ACTOR = Object.freeze({ kind: 'platform', id: 'platform' });
export const DREAM_META_STORE = 'room-dream-meta';

export const LIVE_SESSION_STATUSES = new Set([
  'opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input',
]);
