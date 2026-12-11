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

// 5 unmistakable high-contrast colors -> 5*4*3*2 = 120 ordered 4-quadrant permutations (0.83% blind-guess chance)
export const VISION_CANARY_COLORS = Object.freeze([
  { name: 'red', rgb: [220, 38, 38] },
  { name: 'blue', rgb: [37, 99, 235] },
  { name: 'green', rgb: [22, 163, 74] },
  { name: 'yellow', rgb: [250, 204, 21] },
  { name: 'black', rgb: [20, 20, 20] },
]);

/**
 * Generate a 96x96 2x2 four-quadrant PNG (48x48 per quadrant = clean 3x3 ViT 16px patches, ~160 bytes compressed).
 */
export function generateFourQuadPng(quad, size = 96) {
  const width = size;
  const height = size;
  const halfX = Math.floor(width / 2);
  const halfY = Math.floor(height / 2);
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter: None
    const top = y < halfY;
    for (let x = 0; x < width; x++) {
      const left = x < halfX;
      const rgb = top
        ? (left ? quad.top_left.rgb : quad.top_right.rgb)
        : (left ? quad.bottom_left.rgb : quad.bottom_right.rgb);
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
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function quadSignature(q) {
  return q ? `${q.top_left.name}|${q.top_right.name}|${q.bottom_left.name}|${q.bottom_right.name}` : '';
}

export function pickCanaryQuad(excludeSig = '') {
  for (let attempt = 0; attempt < 12; attempt++) {
    const pool = [...VISION_CANARY_COLORS];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const quad = {
      top_left: pool[0],
      top_right: pool[1],
      bottom_left: pool[2],
      bottom_right: pool[3],
    };
    const sig = quadSignature(quad);
    if (sig !== excludeSig) return { sig, quad };
  }
  const fallback = {
    top_left: VISION_CANARY_COLORS[0],
    top_right: VISION_CANARY_COLORS[1],
    bottom_left: VISION_CANARY_COLORS[2],
    bottom_right: VISION_CANARY_COLORS[3],
  };
  return { sig: quadSignature(fallback), quad: fallback };
}

const COLOR_MAP = Object.freeze({
  red: 'red', crimson: 'red', scarlet: 'red', 红: 'red', 红色: 'red',
  blue: 'blue', azure: 'blue', cobalt: 'blue', 蓝: 'blue', 蓝色: 'blue',
  green: 'green', emerald: 'green', lime: 'green', 绿: 'green', 绿色: 'green',
  yellow: 'yellow', gold: 'yellow', golden: 'yellow', 黄: 'yellow', 黄色: 'yellow',
  black: 'black', charcoal: 'black', dark: 'black', 黑: 'black', 黑色: 'black',
});

const COLOR_WORD_PAT = 'red|crimson|scarlet|blue|azure|cobalt|green|emerald|lime|yellow|gold|golden|black|charcoal|红色|红|蓝色|蓝|绿色|绿|黄色|黄|黑色|黑';
const COLOR_TOKEN_RE = new RegExp(`\\b(red|crimson|scarlet|blue|azure|cobalt|green|emerald|lime|yellow|gold|golden|black|charcoal)\\b|(红色|红|蓝色|蓝|绿色|绿|黄色|黄|黑色|黑)`, 'gi');

const REFUSAL_RE = /cannot\s+(?:view|see|process|read|inspect|accept|handle)\s+(?:the\s+)?images?|unable\s+to\s+(?:view|see|process|read|inspect)\s+(?:the\s+)?images?|(?:don'?t|do\s+not|does\s+not)\s+(?:support|have)\s+(?:vision|image|visual)|text[- ]only\s+model|no\s+(?:vision|image)\s+(?:capability|support|input)|无法(?:查看|看|识别|读取|处理).*图|不能(?:查看|看|识别|读取).*图|不支持(?:图片|图像|视觉|看图)|看不到(?:图片|图像)|纯文本模型/i;

function normalizeColorToken(token) {
  if (typeof token !== 'string') return null;
  return COLOR_MAP[token.trim().toLowerCase()] || null;
}

export function parseFourQuadrantAnswer(text) {
  const raw = String(text || '').trim();
  const empty = { top_left: null, top_right: null, bottom_left: null, bottom_right: null, refusal: false };
  if (!raw) return empty;
  if (REFUSAL_RE.test(raw)) return { ...empty, refusal: true };

  // 1. JSON object
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      const tl = normalizeColorToken(parsed?.top_left ?? parsed?.topLeft ?? parsed?.tl);
      const tr = normalizeColorToken(parsed?.top_right ?? parsed?.topRight ?? parsed?.tr);
      const bl = normalizeColorToken(parsed?.bottom_left ?? parsed?.bottomLeft ?? parsed?.bl);
      const br = normalizeColorToken(parsed?.bottom_right ?? parsed?.bottomRight ?? parsed?.br);
      if (tl && tr && bl && br) return { top_left: tl, top_right: tr, bottom_left: bl, bottom_right: br, refusal: false };
    } catch {}
  }

  // 2. Explicit labeled fields (top_left=..., etc.)
  const matchField = labelRe => {
    const m = raw.match(new RegExp(`(?:${labelRe})\\s*[:=：是]?\\s*["']?(${COLOR_WORD_PAT})`, 'i'));
    return m ? normalizeColorToken(m[1]) : null;
  };
  const tl = matchField('top[_\\s-]?left|tl|左上(?:角|格|块)?');
  const tr = matchField('top[_\\s-]?right|tr|右上(?:角|格|块)?');
  const bl = matchField('bottom[_\\s-]?left|bl|左下(?:角|格|块)?');
  const br = matchField('bottom[_\\s-]?right|br|右下(?:角|格|块)?');
  if (tl && tr && bl && br) {
    return { top_left: tl, top_right: tr, bottom_left: bl, bottom_right: br, refusal: false };
  }

  // 3. Fallback: first four color tokens in reading order
  const found = [];
  for (const m of raw.matchAll(COLOR_TOKEN_RE)) {
    const norm = normalizeColorToken(m[1] || m[2]);
    if (norm) found.push(norm);
    if (found.length >= 4) break;
  }
  if (found.length === 4) {
    return { top_left: found[0], top_right: found[1], bottom_left: found[2], bottom_right: found[3], refusal: false };
  }
  return empty;
}

export function quadMatches(parsed, quad) {
  return Boolean(
    parsed
    && quad
    && parsed.top_left === quad.top_left.name
    && parsed.top_right === quad.top_right.name
    && parsed.bottom_left === quad.bottom_left.name
    && parsed.bottom_right === quad.bottom_right.name
  );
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

async function runSingleCanaryCall({ connection, wireModel, runtime, apiKey, quad, lowLevel, timeoutMs, signal }) {
  const png = generateFourQuadPng(quad, 96);
  const controller = new AbortController();
  const combinedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new Error('视觉探测请求超时')), timeoutMs);
  const maxTokens = wireModel.reasoning ? 512 : 96;
  const deepseekThinking = officialDeepSeekCompletions(connection, wireModel.api, wireModel.baseUrl)
    || (wireModel.api === 'openai-completions' && wireModel.compat?.thinkingFormat === 'deepseek');
  let httpStatus = null;
  try {
    const stream = runtime.models.streamSimple(wireModel, {
      systemPrompt: 'You are a vision capability probe. Inspect the attached 2x2 grid image and answer strictly in the requested format.',
      messages: [{
        role: 'user',
        content: [
          {
            type: 'text',
            text: 'This image is a 2x2 grid of 4 solid colored squares (top_left, top_right, bottom_left, bottom_right), each using a distinct color from: red, blue, green, yellow, black. Reply ONLY with: top_left=<color> top_right=<color> bottom_left=<color> bottom_right=<color>',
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

    const firstPick = pickCanaryQuad('');
    const first = await runSingleCanaryCall({
      connection: targetConn, wireModel, runtime, apiKey, quad: firstPick.quad, lowLevel, timeoutMs, signal,
    });
    if (!first.ok) {
      if (isVisionUnsupportedError(first.httpStatus, first.error)) {
        return saveVerdict('unsupported', `上游接口明确拒绝图片输入：${first.error.slice(0, 140)}`);
      }
      return saveVerdict('unknown', first.error || '视觉探测连接失败', { httpStatus: first.httpStatus });
    }
    const firstParsed = parseFourQuadrantAnswer(first.text);
    if (quadMatches(firstParsed, firstPick.quad)) {
      return saveVerdict('supported', '视觉四色格实测通过', { preview: first.text.slice(0, 60) });
    }
    if (firstParsed.refusal) {
      return saveVerdict('unsupported', '模型回复表示无法查看或不支持图片输入', { preview: first.text.slice(0, 60) });
    }

    // Retry once with a different 4-color permutation to rule out formatting hiccups (2/120 = 1.67% blind guess ceiling)
    const secondPick = pickCanaryQuad(firstPick.sig);
    const second = await runSingleCanaryCall({
      connection: targetConn, wireModel, runtime, apiKey, quad: secondPick.quad, lowLevel, timeoutMs, signal,
    });
    if (!second.ok) {
      if (isVisionUnsupportedError(second.httpStatus, second.error)) {
        return saveVerdict('unsupported', `上游接口明确拒绝图片输入：${second.error.slice(0, 140)}`);
      }
      return saveVerdict('unknown', second.error || '视觉复测连接失败', { httpStatus: second.httpStatus });
    }
    const secondParsed = parseFourQuadrantAnswer(second.text);
    if (quadMatches(secondParsed, secondPick.quad)) {
      return saveVerdict('supported', '视觉四色格复测通过', { preview: second.text.slice(0, 60) });
    }
    if (secondParsed.refusal) {
      return saveVerdict('unsupported', '模型回复表示无法查看或不支持图片输入', { preview: second.text.slice(0, 60) });
    }
    return saveVerdict(
      'unsupported',
      '连续两次视觉四色格校验均未识别出图像内容（模型不支持看图或中转接口剥离了图片）',
      { preview: second.text.slice(0, 60) },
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
