import { existsSync, readFileSync, statSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import { CREDENTIAL_FILE_RE, redactText } from './history-files.mjs';

function readFullJsonlText(filePath) {
  const info = statSync(filePath);
  if (!info.isFile()) return null;
  if (filePath.endsWith('.zst')) {
    const compressed = readFileSync(filePath);
    const full = zstdDecompressSync(compressed).toString('utf8');
    return { raw: full, fileSizeBytes: info.size, truncated: false, readRange: 'full', filePath };
  }
  return { raw: readFileSync(filePath, 'utf8'), fileSizeBytes: info.size, truncated: false, readRange: 'full', filePath };
}

function extractMessageTextFromJsonl(obj) {
  const content = obj?.payload?.message ?? obj?.payload?.content ?? obj?.message?.content ?? obj?.content ?? '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(p => {
        if (typeof p === 'string') return p;
        if (!p || typeof p !== 'object') return '';
        if (p.type === 'tool_use' || p.type === 'toolCall' || p.type === 'thinking') return '';
        return p.text || p.input_text || p.output_text || '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

export function extractTurnsFromJsonlDetailed(filePath) {
  const empty = { turns: [], file_path: filePath || null, coverage: { bidirectional: true, file_size_bytes: 0, truncated: false, read_range: 'missing', total_messages: 0 } };
  if (!filePath || CREDENTIAL_FILE_RE.test(filePath) || !existsSync(filePath)) return empty;
  let loaded;
  try {
    loaded = readFullJsonlText(filePath);
  } catch {
    return empty;
  }
  if (!loaded) return empty;
  const messages = [];
  for (const line of loaded.raw.split(/\r?\n/)) {
    if (!line || !line.startsWith('{')) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const rawRole = String(obj?.payload?.role || obj?.message?.role || obj?.role || '').toLowerCase();
    const isUser = rawRole === 'user' || obj?.type === 'user_message' || obj?.payload?.type === 'user_message';
    const isAssistant = rawRole === 'assistant' || obj?.type === 'agent_message' || obj?.payload?.type === 'agent_message';
    if (!isUser && !isAssistant) continue;
    const text = extractMessageTextFromJsonl(obj);
    const clean = redactText(text);
    if (!clean) continue;
    if (/^<environment_context>|^# AGENTS\.md instructions|^<INSTRUCTIONS>|^<SYSTEM_MESSAGE>/i.test(clean)) continue;
    messages.push({
      role: isUser ? 'user' : 'assistant',
      at: obj.timestamp || obj.created_at || null,
      text: clean,
    });
  }
  return {
    turns: messages,
    file_path: filePath,
    coverage: {
      bidirectional: true,
      file_path: filePath,
      file_size_bytes: loaded.fileSizeBytes,
      truncated: false,
      read_range: 'full',
      total_messages: messages.length,
      selected_messages: messages.length,
    },
  };
}
