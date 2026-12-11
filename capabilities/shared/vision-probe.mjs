import { deflateSync } from 'node:zlib';
import { connectionModel, connectionRuntime, grokProxyHeaders, modelError, ModelCredentialStore, officialDeepSeekCompletions } from '../../bot/src/agent/connections.mjs';
import { lowestThinkingLevel } from '../../bot/src/agent/model.mjs';
import { readVisionCacheByKey, visionCacheKey, writeVisionCacheEntry } from './vision-cache.mjs';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export const VISION_CANARY_PAIRS = Object.freeze([
  { left: { name: 'red', rgb: [229, 57, 53] }, right: { name: 'blue', rgb: [30, 136, 229] } },
  { left: { name: 'green', rgb: [67, 160, 71] }, right: { name: 'yellow', rgb: [253, 216, 53] } },
  { left: { name: 'blue', rgb: [30, 136, 229] }, right: { name: 'yellow', rgb: [253, 216, 53] } },
  { left: { name: 'red', rgb: [229, 57, 53] }, right: { name: 'green', rgb: [67, 160, 71] } },
]);

/** Generate a 64x64 two-color-block PNG (left half + right half) with zero native/external deps. */
export function generateTwoColorPng(leftRgb, rightRgb, size = 64) {
  const width = size;
  const height = size;
  const half = Math.floor(width / 2);
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const rgb = x < half ? leftRgb : rightRgb;
      const pxOff = rowOff + 1 + x * 3;
      raw[pxOff] = rgb[0];
      raw[pxOff + 1] = rgb[1];
      raw[pxOff + 2] = rgb[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB truecolor
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function pickCanaryPair(excludeIndex = -1) {
  const indices = VISION_CANARY_PAIRS.map((_, idx) => idx).filter(idx => idx !== excludeIndex);
  const chosen = indices[Math.floor(Math.random() * indices.length)];
  return { index: chosen, pair: VISION_CANARY_PAIRS[chosen] };
}

const COLOR_MAP = Object.freeze({
  red: 'red', crimson: 'red', scarlet: 'red', 红: 'red', 红色: 'red',
  blue: 'blue', azure: 'blue', cobalt: 'blue', 蓝: 'blue', 蓝色: 'blue',
  green: 'green', emerald: 'green', lime: 'green', 绿: 'green', 绿色: 'green',
  yellow: 'yellow', gold: 'yellow', golden: 'yellow', 黄: 'yellow', 黄色: 'yellow',
});

const COLOR_TOKEN_RE = /\b(red|crimson|scarlet|blue|azure|cobalt|green|emerald|lime|yellow|gold|golden)\b|(红色|红|蓝色|蓝|绿色|绿|黄色|黄)/gi;

const REFUSAL_RE = /cannot\s+(?:view|see|process|read|inspect|accept|handle)\s+(?:the\s+)?images?|unable\s+to\s+(?:view|see|process|read|inspect)\s+(?:the\s+)?images?|(?:don'?t|do\s+not|does\s+not)\s+(?:support|have)\s+(?:vision|image|visual)|text[- ]only\s+model|no\s+(?:vision|image)\s+(?:capability|support|input)|无法(?:查看|看|识别|读取|处理).*图|不能(?:查看|看|识别|读取).*图|不支持(?:图片|图像|视觉|看图)|看不到(?:图片|图像)|纯文本模型/i;

export function parseTwoColorAnswer(text) {
  const raw = String(text || '').trim();
  if (!raw) return { left: null, right: null, refusal: false };
  if (REFUSAL_RE.test(raw)) return { left: null, right: null, refusal: true };

  // Try JSON object first
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      const l = normalizeColorToken(parsed?.left);
      const r = normalizeColorToken(parsed?.right);
      if (l && r) return { left: l, right: r, refusal: false };
    } catch {}
  }

  // Try explicit left=... / right=...
  const leftMatch = raw.match(/(?:left|左(?:侧|边|半)?)\s*[:=：是]?\s*["']?(red|crimson|scarlet|blue|azure|cobalt|green|emerald|lime|yellow|gold|golden|红色|红|蓝色|蓝|绿色|绿|黄色|黄)/i);
  const rightMatch = raw.match(/(?:right|右(?:侧|边|半)?)\s*[:=：是]?\s*["']?(red|crimson|scarlet|blue|azure|cobalt|green|emerald|lime|yellow|gold|golden|红色|红|蓝色|蓝|绿色|绿|黄色|黄)/i);
  if (leftMatch && rightMatch) {
    return {
      left: normalizeColorToken(leftMatch[1]),
      right: normalizeColorToken(rightMatch[1]),
      refusal: false,
    };
  }

  // Fallback: first two distinct color tokens in order
  const found = [];
  for (const m of raw.matchAll(COLOR_TOKEN_RE)) {
    const norm = normalizeColorToken(m[1] || m[2]);
    if (norm) found.push(norm);
    if (found.length >= 2) break;
  }
  if (found.length >= 2) return { left: found[0], right: found[1], refusal: false };
  return { left: null, right: null, refusal: false };
}

function normalizeColorToken(token) {
  if (typeof token !== 'string') return null;
  return COLOR_MAP[token.trim().toLowerCase()] || null;
}

/** Detect explicit upstream 4xx errors stating the model/endpoint does not support image input. */
export function isVisionUnsupportedError(httpStatus, errorText) {
  const status = Number(httpStatus || 0);
  if (status && (status === 401 || status === 402 || status === 403 || status === 429 || status >= 500)) {
    return false;
  }
  const text = String(errorText || '');
  if (!text) return false;
  if (/messages\[\d+\]\.content.*(?:must\s+be\s+a?\s*string|expected\s+a?\s*string|cannot\s+be\s+an?\s*array)/i.test(text)) {
    return true;
  }
  const mentionsImage = /\b(image_url|input_image|image\s*input|image\s*content|images?|vision|multimodal)\b|图片|图像|视觉|多模态/i.test(text);
  if (!mentionsImage) return false;
  return /unknown\s+variant\s+[`"']?(?:image_url|input_image|image)[`"']?|does\s+not\s+support\s+(?:image|vision|multimodal)|(?:image|vision|multimodal)s?\s+(?:is|are)\s+not\s+supported|unsupported\s+(?:content\s+)?type.*image|invalid\s+(?:content\s+)?type.*image|not\s+a\s+(?:vision|multimodal)\s+model|cannot\s+(?:process|accept|read)\s+images?|only\s+supports?\s+text|expected\s+.*string.*got\s+.*(?:array|image)|不支持(?:图片|图像|视觉|多模态|看图)|仅支持纯?文本|无法处理(?:图片|图像)/i.test(text);
}

const inFlightProbes = new Map();

function buildTempCredentialStore(connection, tempApiKey, fallbackStore) {
  if (typeof tempApiKey === 'string' && tempApiKey.trim()) {
    return new ModelCredentialStore(null, { ...connection, apiKey: tempApiKey.trim() });
  }
  return fallbackStore || new ModelCredentialStore(connection.connectionStore, connection);
}

async function runSingleCanaryCall({ connection, wireModel, runtime, apiKey, pair, lowLevel, timeoutMs, signal }) {
  const png = generateTwoColorPng(pair.left.rgb, pair.right.rgb, 64);
  const controller = new AbortController();
  const combinedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new Error('视觉探测请求超时')), timeoutMs);
  const maxTokens = wireModel.reasoning ? 512 : 64;
  const deepseekThinking = officialDeepSeekCompletions(connection, wireModel.api, wireModel.baseUrl)
    || (wireModel.api === 'openai-completions' && wireModel.compat?.thinkingFormat === 'deepseek');
  let httpStatus = null;
  try {
    const stream = runtime.models.streamSimple(wireModel, {
      systemPrompt: 'You are a vision capability probe. Inspect the attached image and answer strictly in the requested format.',
      messages: [{
        role: 'user',
        content: [
          {
            type: 'text',
            text: 'This image is split vertically into two solid color halves (left half and right half), using colors from: red, blue, green, yellow. Reply ONLY with: left=<color> right=<color>',
          },
          {
            type: 'image',
            data: png.toString('base64'),
            mimeType: 'image/png',
          },
        ],
        timestamp: Date.now(),
      }],
    }, {
      apiKey,
      maxTokens,
      signal: combinedSignal,
      timeoutMs: Math.max(4000, timeoutMs - 500),
      sessionId: `summon-vision-probe-${connection.id || 'conn'}`,
      maxRetries: 0,
      ...(lowLevel === 'off' && wireModel.thinkingLevels?.includes('off')
        ? { reasoning: 'off' }
        : (lowLevel && lowLevel !== 'off' ? { reasoning: lowLevel } : {})),
      ...(connection.kind === 'codex' ? { transport: 'sse' } : {}),
      ...(deepseekThinking && lowLevel === 'off' ? {
        onPayload: payload => {
          const { reasoning_effort, ...body } = payload;
          return { ...body, thinking: { ...body.thinking, type: 'disabled' } };
        },
      } : {}),
      fetch: async (input, init) => {
        const res = await fetch(input, { ...init, redirect: 'error' });
        httpStatus = res.status;
        return res;
      },
    });
    let text = '';
    for await (const event of stream) {
      if (event?.type === 'text_delta' && typeof event.delta === 'string') text += event.delta;
      if (event?.type === 'error') {
        const msg = event.error?.errorMessage || event.error?.message || event.reason || '模型返回错误';
        return { ok: false, httpStatus, error: modelError(msg) };
      }
      if (event?.type === 'done') {
        if (event.message?.stopReason === 'error' || event.message?.errorMessage) {
          return { ok: false, httpStatus, error: modelError(event.message.errorMessage || '模型调用失败') };
        }
        break;
      }
    }
    return { ok: true, httpStatus: httpStatus || 200, text: text.trim() };
  } catch (error) {
    return { ok: false, httpStatus, error: modelError(error) || String(error?.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Live end-to-end vision canary probe for a chat connection + model.
 * Persists supported/unsupported verdicts in model-vision-cache.json keyed by (connId, baseUrl, api, model).
 */
export async function probeChatModelVision({
  dataRoot,
  connection,
  modelId = connection?.model,
  credentials = null,
  tempApiKey = null,
  force = false,
  timeoutMs = 15_000,
  signal = null,
} = {}) {
  if (!connection || !modelId) {
    return { status: 'unknown', detail: '缺少模型连接或模型 ID', checked_at: new Date().toISOString() };
  }
  const targetConn = { ...connection, model: modelId };
  const baseModel = connectionModel(targetConn, { visionStatus: null });
  const cacheKey = visionCacheKey(targetConn, baseModel.id, baseModel.api, baseModel.baseUrl);
  const cacheTarget = dataRoot || targetConn;

  if (!force) {
    const cached = readVisionCacheByKey(cacheTarget, cacheKey);
    if (cached && (cached.status === 'supported' || cached.status === 'unsupported')) {
      return { ...cached, cached: true };
    }
  }

  if (!force && inFlightProbes.has(cacheKey)) {
    return inFlightProbes.get(cacheKey);
  }

  const run = (async () => {
    const started = Date.now();
    const wireModel = {
      ...baseModel,
      input: ['text', 'image'],
      ...(targetConn.kind === 'grok' ? { headers: { ...baseModel.headers, ...grokProxyHeaders(targetConn) } } : {}),
    };
    const lowLevel = lowestThinkingLevel(baseModel);
    const credStore = buildTempCredentialStore(targetConn, tempApiKey, credentials);
    const runtime = connectionRuntime(targetConn, credStore, wireModel);

    let apiKey = '';
    try {
      const resolved = await runtime.models.getAuth(targetConn.id, { signal: signal || AbortSignal.timeout(8000) });
      if (!resolved && !targetConn.allowNoKey) {
        return { status: 'unknown', detail: '尚未完成授权或未填写 API Key', checked_at: new Date().toISOString(), latencyMs: Date.now() - started };
      }
      apiKey = resolved?.auth?.apiKey ?? (targetConn.allowNoKey ? 'summon-keyless' : '');
    } catch (error) {
      return { status: 'unknown', detail: modelError(error) || '读取凭据失败', checked_at: new Date().toISOString(), latencyMs: Date.now() - started };
    }

    const saveVerdict = (status, detail, extra = {}) => {
      const checked_at = new Date().toISOString();
      const record = {
        status,
        detail,
        checked_at,
        connectionId: targetConn.id,
        model: baseModel.id,
        api: baseModel.api,
        baseUrl: baseModel.baseUrl,
      };
      if (status === 'supported' || status === 'unsupported') {
        try { writeVisionCacheEntry(cacheTarget, cacheKey, record); } catch {}
      }
      return { ...record, latencyMs: Date.now() - started, ...extra };
    };

    const firstPick = pickCanaryPair(-1);
    const first = await runSingleCanaryCall({
      connection: targetConn, wireModel, runtime, apiKey, pair: firstPick.pair, lowLevel, timeoutMs, signal,
    });
    if (!first.ok) {
      if (isVisionUnsupportedError(first.httpStatus, first.error)) {
        return saveVerdict('unsupported', `上游接口明确拒绝图片输入：${first.error.slice(0, 140)}`);
      }
      return saveVerdict('unknown', first.error || '视觉探测连接失败', { httpStatus: first.httpStatus });
    }
    const firstParsed = parseTwoColorAnswer(first.text);
    if (firstParsed.left === firstPick.pair.left.name && firstParsed.right === firstPick.pair.right.name) {
      return saveVerdict('supported', '视觉色块实测通过', { preview: first.text.slice(0, 40) });
    }
    if (firstParsed.refusal) {
      return saveVerdict('unsupported', '模型回复表示无法查看或不支持图片输入', { preview: first.text.slice(0, 40) });
    }

    // Retry once with a guaranteed different color pair to rule out formatting hiccups
    const secondPick = pickCanaryPair(firstPick.index);
    const second = await runSingleCanaryCall({
      connection: targetConn, wireModel, runtime, apiKey, pair: secondPick.pair, lowLevel, timeoutMs, signal,
    });
    if (!second.ok) {
      if (isVisionUnsupportedError(second.httpStatus, second.error)) {
        return saveVerdict('unsupported', `上游接口明确拒绝图片输入：${second.error.slice(0, 140)}`);
      }
      return saveVerdict('unknown', second.error || '视觉复测连接失败', { httpStatus: second.httpStatus });
    }
    const secondParsed = parseTwoColorAnswer(second.text);
    if (secondParsed.left === secondPick.pair.left.name && secondParsed.right === secondPick.pair.right.name) {
      return saveVerdict('supported', '视觉色块复测通过', { preview: second.text.slice(0, 40) });
    }
    if (secondParsed.refusal) {
      return saveVerdict('unsupported', '模型回复表示无法查看或不支持图片输入', { preview: second.text.slice(0, 40) });
    }
    return saveVerdict(
      'unsupported',
      '连续两次视觉色块校验均未识别出图像内容（模型不支持看图或中转接口剥离了图片）',
      { preview: second.text.slice(0, 40) },
    );
  })();

  if (!force) inFlightProbes.set(cacheKey, run);
  try {
    return await run;
  } finally {
    if (!force && inFlightProbes.get(cacheKey) === run) inFlightProbes.delete(cacheKey);
  }
}

export function visionRejectionMessage(modelId, vision) {
  const detail = vision?.detail ? `（${vision.detail}）` : '';
  return `实测模型「${modelId}」不支持图片输入${detail}，无法用于主聊天与界面验收。请换用支持多模态的模型，或检查中转接口是否剥离了图片；该连接仍可保存并用于快读（fast_read）与进度观察。`;
}
