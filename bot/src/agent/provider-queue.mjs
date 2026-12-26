const BACKGROUND_PURPOSES = new Set([
  'tension_supervisor',
  'tension_supervisor_hub',
  'reflection',
  'reflection_shadow',
  'discovery',
  'discovery_shadow',
  'pulse_glance',
  'room_dream',
  'task_observer',
  'quota_advisor',
  'investigation',
]);

const TRIAGE_PURPOSES = new Set([
  'fast_read',
  'peer_watch',
]);

const DEFAULT_MAX_CONCURRENT = 6;
const MIN_CONCURRENT = 1;
const MIN_RETRY_AFTER_MS = 1_000;
export const MAX_INLINE_RETRY_AFTER_MS = 60_000;
const MAX_COOLDOWN_MS = 300_000;

export function priorityForPurpose(purpose) {
  if (!purpose) return 0;
  if (TRIAGE_PURPOSES.has(purpose)) return 1;
  if (BACKGROUND_PURPOSES.has(purpose)) return 2;
  return 0;
}

export function parseRetryAfterMs(raw) {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const seconds = Number(text);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(MAX_COOLDOWN_MS, Math.max(MIN_RETRY_AFTER_MS, Math.round(seconds * 1000)));
  }
  const dateMs = Date.parse(text);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(MAX_COOLDOWN_MS, Math.max(MIN_RETRY_AFTER_MS, Math.round(delta)));
  }
  return null;
}

function createAbortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const err = new Error(typeof signal?.reason === 'string' && signal.reason ? signal.reason : 'Aborted while waiting in provider rate queue');
  err.name = 'AbortError';
  return err;
}

/**
 * Per-connection priority concurrency & adaptive 429 AIMD backoff queue.
 * - Healthy connections run up to `maxLimit` concurrent requests with zero added delay.
 * - On HTTP 429 (non-quota), halves effective concurrency (down to 1) and applies Retry-After /
 *   exponential cooldown so foreground conversation turns preempt fast_read & background aux bursts.
 * - Gradually restores concurrency after consecutive clean responses.
 */
export class ConnectionRateQueue {
  constructor({ defaultLimit = DEFAULT_MAX_CONCURRENT } = {}) {
    this.defaultLimit = Math.max(1, Number(defaultLimit) || DEFAULT_MAX_CONCURRENT);
    this.buckets = new Map();
    this.seq = 0;
  }

  #bucket(connectionId) {
    const key = String(connectionId || 'default');
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        inFlight: 0,
        limit: this.defaultLimit,
        maxLimit: this.defaultLimit,
        cooldownUntil: 0,
        consecutive429: 0,
        consecutiveOk: 0,
        queue: [],
        timer: null,
      };
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  #schedulePump(bucket) {
    if (bucket.timer) {
      clearTimeout(bucket.timer);
      bucket.timer = null;
    }
    if (!bucket.queue.length) return;
    const waitMs = bucket.cooldownUntil - Date.now();
    if (waitMs <= 0) {
      this.#pump(bucket);
      return;
    }
    bucket.timer = setTimeout(() => {
      bucket.timer = null;
      this.#pump(bucket);
    }, waitMs);
    bucket.timer.unref?.();
  }

  #pump(bucket) {
    if (!bucket.queue.length) return;
    const now = Date.now();
    if (bucket.cooldownUntil > now) {
      this.#schedulePump(bucket);
      return;
    }
    while (bucket.inFlight < bucket.limit && bucket.queue.length > 0) {
      const entry = bucket.queue.shift();
      if (!entry || entry.cancelled) continue;
      entry.cleanup?.();
      bucket.inFlight += 1;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        bucket.inFlight = Math.max(0, bucket.inFlight - 1);
        this.#pump(bucket);
      };
      entry.resolve(release);
    }
  }

  acquire(connectionId, { priority = 0, signal = null } = {}) {
    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal));
    }
    const bucket = this.#bucket(connectionId);
    const now = Date.now();
    if (bucket.inFlight < bucket.limit && bucket.cooldownUntil <= now && bucket.queue.length === 0) {
      bucket.inFlight += 1;
      let released = false;
      return Promise.resolve(() => {
        if (released) return;
        released = true;
        bucket.inFlight = Math.max(0, bucket.inFlight - 1);
        this.#pump(bucket);
      });
    }

    return new Promise((resolve, reject) => {
      const entry = {
        priority: Number(priority) || 0,
        seq: ++this.seq,
        cancelled: false,
        resolve,
        cleanup: null,
      };
      if (signal) {
        const onAbort = () => {
          if (entry.cancelled) return;
          entry.cancelled = true;
          const idx = bucket.queue.indexOf(entry);
          if (idx >= 0) bucket.queue.splice(idx, 1);
          reject(createAbortError(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanup = () => signal.removeEventListener('abort', onAbort);
      }
      // Maintain priority ordering (lower priority number runs first; FIFO within same tier).
      let insertAt = bucket.queue.length;
      for (let i = 0; i < bucket.queue.length; i++) {
        if (entry.priority < bucket.queue[i].priority) {
          insertAt = i;
          break;
        }
      }
      bucket.queue.splice(insertAt, 0, entry);
      this.#schedulePump(bucket);
    });
  }

  noteRateLimit(connectionId, retryAfterMs = null) {
    const bucket = this.#bucket(connectionId);
    bucket.consecutive429 += 1;
    bucket.consecutiveOk = 0;
    bucket.limit = Math.max(MIN_CONCURRENT, Math.floor(bucket.limit / 2));
    const jitter = Math.floor(Math.random() * 400);
    const delayMs = Number.isFinite(retryAfterMs) && retryAfterMs > 0
      ? Math.min(MAX_COOLDOWN_MS, Math.max(MIN_RETRY_AFTER_MS, retryAfterMs)) + jitter
      : Math.min(15_000, 1200 * (2 ** Math.min(bucket.consecutive429 - 1, 3))) + jitter;
    bucket.cooldownUntil = Math.max(bucket.cooldownUntil, Date.now() + delayMs);
    this.#schedulePump(bucket);
    return delayMs;
  }

  noteSuccess(connectionId) {
    const bucket = this.#bucket(connectionId);
    bucket.consecutive429 = 0;
    bucket.consecutiveOk += 1;
    if (bucket.limit < bucket.maxLimit && bucket.consecutiveOk >= 4) {
      bucket.limit = Math.min(bucket.maxLimit, bucket.limit + 1);
      bucket.consecutiveOk = 0;
      this.#pump(bucket);
    }
  }
}
