import { roomTools } from './contract-rooms.mjs';
import { workTools } from './contract-work.mjs';
import { managementTools } from './contract-management.mjs';
import { validateAgainst } from './contract-validation.mjs';

export const protocolVersion = 3;

// [name, description, modelInputSchema, validationSchema, toPlatformArgs?]
const definitions = [...roomTools, ...workTools, ...managementTools];
export const tools = Object.freeze(definitions.map(([name, description, inputSchema, _validationSchema, toPlatformArgs]) =>
  Object.freeze({ name, description, inputSchema, toPlatformArgs })));
export const toolNames = Object.freeze(tools.map(tool => tool.name));
const byName = new Map(tools.map(tool => [tool.name, tool]));
const runtimeInputs = new Map(definitions.map(([name, _description, _inputSchema, validationSchema]) => [name, validationSchema]));
export const readTools = new Set(['find', 'read', 'inspect_visual']);
export const user = Object.freeze({ kind: 'user', id: 'user' });

export function reject(code, message, status = 400, details) {
  throw Object.assign(new Error(message), { code, status, details });
}

export function identity(value) {
  if (typeof value === 'string') value = value === user.id ? user : { kind: 'bot', id: value };
  if (!['bot', 'user'].includes(value?.kind) || typeof value.id !== 'string' || !value.id || value.id.length > 256) {
    reject('invalid_identity', 'Invalid principal reference');
  }
  if (value.kind === 'user' && value.id !== user.id) reject('invalid_identity', 'User identity is not available');
  return { kind: value.kind, id: value.id };
}

export const sameIdentity = (left, right) => left?.kind === right?.kind && left?.id === right?.id;
export const sameRef = (left, right) => Boolean(left && right && left.kind === right.kind && left.id === right.id);
export const keyOf = (...parts) => JSON.stringify(parts);

export function idOf(value, kind) {
  if (typeof value === 'string' && value.trim() && value.length <= 512) return value;
  if (value?.kind === kind && typeof value.id === 'string' && value.id.trim() && value.id.length <= 512) return value.id;
  reject('invalid_ref', `Expected a ${kind} reference`);
}

export function validateTool(name, args) {
  const tool = byName.get(name);
  if (!tool) reject('tool_not_found', 'Unknown platform tool', 404);
  const schema = runtimeInputs.get(name) ?? tool.inputSchema;
  const err = validateAgainst(schema, args);
  if (err) {
    const hint = name === 'read' && (err === 'unknown field "ref.path"' || err === 'unknown field "ref.directory"')
      ? ' (put path/directory at top level, not inside ref — e.g. {ref:{kind:"knowledge",id:"shared"}, path:"x.md"})'
      : '';
    reject('invalid_arguments', `Invalid arguments for ${name}: ${err}${hint}`);
  }
}

export function assertRevision(current, supplied, field = 'revision') {
  if (current !== supplied) reject('revision_conflict', `Current ${field} has changed`, 409, { [field]: current });
}

export function page(items, cursor, limit = 50) {
  const index = cursor == null || cursor === '' ? -1 : items.findIndex(item => item.id === cursor);
  if (index === -1 && cursor) reject('cursor_expired', 'The cursor is no longer readable', 409);
  const result = items.slice(index + 1, index + 1 + limit);
  return { items: result, next_cursor: items.length > index + 1 + result.length ? result.at(-1).id : null };
}
