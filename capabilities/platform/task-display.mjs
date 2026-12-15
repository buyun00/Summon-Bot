export const WORK_QUIET_THRESHOLD_MS = 120_000;

export function cleanText(value, maxLen = 200) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function cleanDisplayText(value, maxLen = 90) {
  if (typeof value !== 'string') return '';
  const stripped = value
    .replace(/\[([^\]\r\n]+)\]\([^)\r\n]*\)/g, '$1')
    .replace(/\[([^\]\r\n]{1,40})$/g, '$1')
    .replace(/(?:^|\s)#{1,6}\s+/g, ' ')
    .replace(/(?:^|\s)[-*•]\s+/g, ' ')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.slice(0, maxLen);
}

export function formatShortQuiet(ms) {
  const min = Math.max(1, Math.floor(ms / 60_000));
  if (min < 60) return `${min} 分钟没动静`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} 小时 ${m} 分没动静` : `${h} 小时没动静`;
}

export function quantizeSilentMs(ms) {
  if (!Number.isFinite(ms) || ms < 60_000) return 0;
  return Math.floor(ms / 60_000) * 60_000;
}
