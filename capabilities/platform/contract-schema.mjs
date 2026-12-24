export const text = { type: 'string' };
export const integer = { type: 'integer', minimum: 0 };
export const flag = { type: 'boolean' };
export const value = {};
export const oneOf = (...values) => ({ enum: values });
export const array = items => ({ type: 'array', items });
export const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
export const nullableText = { anyOf: [text, { type: 'null' }] };

export const kinds = ['bot', 'room', 'event', 'file', 'session', 'wakeup', 'conversation', 'call', 'wait', 'workspace', 'engine', 'capability', 'knowledge', 'vault', 'tension', 'idea'];
// Read-only reference kinds (NEVER added to general writable/control `ref`).
export const readKinds = [...kinds, 'work_case', 'claim', 'open_question', 'task'];
export const typedRef = (...types) => object({ kind: oneOf(...types), id: text }, ['kind', 'id']);
const workspaceFileRef = object({ kind: oneOf('workspace_file'), workspace_id: text, path: text }, ['kind', 'workspace_id', 'path']);
export const ref = { anyOf: [typedRef(...kinds, 'user'), workspaceFileRef] };
export const readRef = { anyOf: [typedRef(...readKinds, 'user'), workspaceFileRef] };
export const principal = { anyOf: [text, typedRef('bot', 'user', 'room_members')] };
export const refOrId = { anyOf: [ref, text] };
export const roomOrId = { anyOf: [typedRef('room'), text] };
export const eventOrId = { anyOf: [typedRef('event'), text] };

// Lean model-facing schema primitives (omit additionalProperties:false and empty required:[]
// while validateTool() still enforces full strict schemas via runtimeInputs).
export const mObj = (properties, required) => ({
  type: 'object',
  properties,
  ...(required?.length ? { required } : {}),
});
export const mRef = mObj({ kind: text, id: text, workspace_id: text, path: text }, ['kind']);
