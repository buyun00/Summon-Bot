export const connectionWaitMs = 180000;
export const CODEX_STATIC_INSTRUCTIONS = 'Follow the developer and user instructions in this conversation.';
export const wireReasoningEffort = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/i.test(value) ? value : null;
export const budgetThinkingLevels = new Set(['minimal', 'low', 'medium', 'high']);
export const codexTerminalEvents = new Set(['response.done', 'response.completed', 'response.incomplete', 'response.failed']);
export const timeoutError = phase => Object.assign(new Error(`Model request timed out during ${phase}`), { code: 'MODEL_DEADLINE' });
export const transientNetworkCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH',
  'EHOSTUNREACH', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED']);
