import { roleIds } from '../bot-management/roles.mjs';

export const protocolVersion = 3;

const text = { type: 'string' };
const integer = { type: 'integer', minimum: 0 };
const number = { type: 'number' };
const flag = { type: 'boolean' };
const value = {};
const oneOf = (...values) => ({ enum: values });
const array = items => ({ type: 'array', items });
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const kinds = ['bot', 'room', 'event', 'file', 'session', 'wakeup', 'conversation', 'call', 'wait', 'workspace', 'engine', 'capability', 'knowledge', 'vault', 'tension', 'idea'];
const typedRef = (...types) => object({ kind: oneOf(...types), id: text }, ['kind', 'id']);
const workspaceFileRef = object({ kind: oneOf('workspace_file'), workspace_id: text, path: text }, ['kind', 'workspace_id', 'path']);
const ref = { anyOf: [typedRef(...kinds, 'user'), workspaceFileRef] };
const principal = { anyOf: [text, typedRef('bot', 'user', 'room_members')] };
const refOrId = { anyOf: [ref, text] };
const roomOrId = { anyOf: [typedRef('room'), text] };
const eventOrId = { anyOf: [typedRef('event'), text] };
const references = array(ref);
const secretTarget = object({
  kind: oneOf('hub_login', 'hub_register', 'hub_password', 'env', 'vault', 'model_api_key', 'file_env', 'session_input'),
  label: text,
  hub_url: text,
  connection_id: text,
  provider: text,
  base_url: text,
  model: text,
  name: text,
  activate: flag,
  workspace: text,
  path: text,
  session_id: text,
  request_id: text,
  control_version: integer,
  vault_id: text,
  vault_name: text,
  vault_category: text,
  vault_note: text,
}, ['kind']);
const promptOption = object({
  id: text,
  label: text,
  description: text,
  recommended: flag,
  tone: oneOf('default', 'primary', 'danger'),
}, ['id', 'label']);
const promptQuestion = object({
  id: text,
  label: text,
  mode: oneOf('single', 'multi', 'text', 'secret'),
  required: flag,
  allow_custom: flag,
  custom_placeholder: text,
  secret: flag,
  field: text,
  env_name: text,
  default_value: text,
  hint: text,
  options: array(promptOption),
}, ['id', 'label', 'mode']);
const messagePrompt = object({
  kind: oneOf('question', 'permission', 'confirm', 'secret'),
  title: text,
  description: text,
  submit_label: text,
  secret_target: secretTarget,
  questions: array(promptQuestion),
});
const promptAnswerItem = object({
  question_id: text,
  label: text,
  selected_ids: array(text),
  selected_labels: array(text),
  custom_text: text,
  redacted: flag,
}, ['question_id']);
const secretDeliveryReceipt = object({
  target_kind: text,
  target_label: text,
  configured_keys: array(text),
  detail: text,
});
const messagePromptResponse = object({
  prompt_message_id: text,
  skipped: flag,
  answers: array(promptAnswerItem),
  secret_delivery: secretDeliveryReceipt,
}, ['prompt_message_id', 'answers']);
const closePromptItem = {
  anyOf: [
    eventOrId,
    object({ message_id: eventOrId, reason: text }, ['message_id']),
  ],
};
const roomMessageFields = {
  text,
  details: text,
  attachments: array(refOrId),
  references,
  mentions: array(principal),
  reply_to: eventOrId,
  for_session_id: text,
  task_id: text,
  origin_message_id: eventOrId,
  awaiting_reply: flag,
  surface_to_summon: { anyOf: [flag, text] },
  end_turn: flag,
  prompt: messagePrompt,
  prompt_response: messagePromptResponse,
  close_prompts: array(closePromptItem),
};
const executionRef = object({ kind: oneOf('session', 'conversation'), id: text }, ['kind', 'id']);
const executionRefOrId = { anyOf: [executionRef, text] };
const subscriptionRules = [
  object({
    kind: oneOf('room_base'),
    room: roomOrId,
    mode: oneOf('all', 'mentions'),
    message_count: { type: 'integer', minimum: 1, description: 'New messages between EggBot observations in this group.' },
  }, ['kind', 'room', 'mode']),
  object({
    kind: oneOf('event'),
    room: roomOrId,
    type: text,
    author: { anyOf: [text, typedRef('bot', 'user'), object({ kind: oneOf('platform'), id: oneOf('platform') }, ['kind', 'id'])] },
    ref,
  }, ['kind', 'type']),
];
const timeFields = {
  at: { ...text, description: 'Due timestamp with time zone.' },
  scope: { ...ref, description: 'Use the Room reference for a reminder about that conversation.' },
  note: { ...text, description: 'Optional context note for this reminder.' },
  expires_at: { ...text, description: 'Optional ISO expiry timestamp after which the reminder silently archives without firing.' },
};
const interval = { type: 'integer', minimum: 1000 };

function parseJsonIfString(val) {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return val;
  try { return JSON.parse(trimmed); } catch { return val; }
}

function coerceBoolIfString(val) {
  if (val === 'true') return true;
  if (val === 'false') return false;
  return val;
}

function normalizePromptInput(raw) {
  const parsed = parseJsonIfString(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
  const out = { ...parsed };
  if (out.secret_target !== undefined) out.secret_target = parseJsonIfString(out.secret_target);
  if (out.questions !== undefined) {
    const qs = parseJsonIfString(out.questions);
    out.questions = Array.isArray(qs) ? qs.map(rawQ => {
      const q = parseJsonIfString(rawQ);
      if (!q || typeof q !== 'object' || Array.isArray(q)) return q;
      const nq = { ...q };
      if (nq.required !== undefined) nq.required = coerceBoolIfString(nq.required);
      if (nq.allow_custom !== undefined) nq.allow_custom = coerceBoolIfString(nq.allow_custom);
      if (nq.secret !== undefined) nq.secret = coerceBoolIfString(nq.secret);
      if (nq.options !== undefined) {
        const opts = parseJsonIfString(nq.options);
        nq.options = Array.isArray(opts) ? opts.map(rawOpt => {
          const opt = parseJsonIfString(rawOpt);
          if (!opt || typeof opt !== 'object' || Array.isArray(opt)) return opt;
          return opt.recommended !== undefined ? { ...opt, recommended: coerceBoolIfString(opt.recommended) } : opt;
        }) : opts;
      }
      return nq;
    }) : qs;
  }
  return out;
}

function sendPlatformArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  const rawMessage = parseJsonIfString(args.message);
  let flat;
  if (rawMessage && typeof rawMessage === 'object' && !Array.isArray(rawMessage)) {
    const { message: _ignored, ...rest } = args;
    // Preserve sibling fields (e.g. prompt, surface_to_summon, mentions, to) placed alongside `message`
    // instead of silently discarding them; explicit keys inside `message` take precedence.
    flat = { ...rest, ...rawMessage };
  } else {
    flat = { ...args };
  }
  if (flat.prompt !== undefined) flat.prompt = normalizePromptInput(flat.prompt);
  if (flat.prompt_response !== undefined) flat.prompt_response = parseJsonIfString(flat.prompt_response);
  if (flat.attachments !== undefined) flat.attachments = parseJsonIfString(flat.attachments);
  if (flat.references !== undefined) flat.references = parseJsonIfString(flat.references);
  if (flat.mentions !== undefined) flat.mentions = parseJsonIfString(flat.mentions);
  if (flat.close_prompts !== undefined) flat.close_prompts = parseJsonIfString(flat.close_prompts);
  if (flat.awaiting_reply !== undefined) flat.awaiting_reply = coerceBoolIfString(flat.awaiting_reply);
  if (flat.end_turn !== undefined) flat.end_turn = coerceBoolIfString(flat.end_turn);
  if (flat.surface_to_summon !== undefined) flat.surface_to_summon = coerceBoolIfString(flat.surface_to_summon);
  return flat;
}

function updateTaskPlatformArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  const out = { ...args };
  if (out.gate !== undefined) {
    const g = parseJsonIfString(out.gate);
    out.gate = (g && typeof g === 'object' && !Array.isArray(g))
      ? { ...g, ...(g.locked !== undefined ? { locked: coerceBoolIfString(g.locked) } : {}) }
      : g;
  }
  if (out.steps !== undefined) out.steps = parseJsonIfString(out.steps);
  if (out.step_updates !== undefined) out.step_updates = parseJsonIfString(out.step_updates);
  if (out.remove_step_ids !== undefined) out.remove_step_ids = parseJsonIfString(out.remove_step_ids);
  if (out.replace_steps !== undefined) out.replace_steps = coerceBoolIfString(out.replace_steps);
  if (out.clear !== undefined) out.clear = coerceBoolIfString(out.clear);
  return out;
}

function recordMemoryPlatformArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  const out = { ...args };
  if (out.remove !== undefined) out.remove = coerceBoolIfString(out.remove);
  return out;
}

function wakeupPlatformArgs({ subscription, ...args }) {
  if (args.event_or_time?.kind === 'recurring_time') args.event_or_time = { ...args.event_or_time, kind: 'time' };
  if (subscription === 'new' || subscription === undefined) return args;
  if (typeof subscription === 'string') return { ...args, id: subscription };
  return { ...args, ...subscription };
}

const nullableText = { anyOf: [text, { type: 'null' }] };
const purposeModelOverride = object({ connection_id: text, id: text, thinking_level: nullableText });
const model = { anyOf: [
  refOrId,
  object({ mode: oneOf('follow_default') }, ['mode']),
  object({ mode: oneOf('follow_connection'), connection_id: text }, ['mode', 'connection_id']),
  object({
    mode: oneOf('custom'),
    connection_id: text,
    id: text,
    thinking_level: nullableText,
    purposes: object({ fast_read: purposeModelOverride, task_observer: purposeModelOverride, conversation: purposeModelOverride, pi_session: purposeModelOverride, reflection: purposeModelOverride }),
  }, ['mode', 'connection_id']),
  object({
    connection_id: text,
    id: text,
    thinking_level: nullableText,
    purposes: object({ fast_read: purposeModelOverride, task_observer: purposeModelOverride, conversation: purposeModelOverride, pi_session: purposeModelOverride, reflection: purposeModelOverride }),
  }, ['connection_id']),
  { type: 'null' },
] };

const sessionEngine = { type: 'string', description: 'Execution engine: "pi" (lightweight multi-step task, log/status/CI check, one-off script, or doc synthesis), "exec" (deterministic one-shot shell or Bot script), or any available session tool id listed in workbench_static.tools (e.g. "agy", "codex", "opencode", "claude-code", "grok-build", or custom ACP tools).' };
const sessionWorkspace = { ...text, description: 'A workspace id from find(kind=workspace) or any absolute host directory path (e.g. D:\\Worktrees\\project).' };
const openSessionInput = object({
  engine: sessionEngine,
  tier: oneOf('fast', 'standard', 'deep'),
  input: value,
  env: value,
  api_grants: value,
  workspace: sessionWorkspace,
  access: oneOf('read', 'write'),
  task_id: text,
  release_message_id: eventOrId,
  source_kind: oneOf('user', 'task', 'mandate', 'autonomous'),
  mandate_id: text,
  mandate_version: integer,
  experiment_id: text,
  sandbox: oneOf('danger-full-access', 'workspace-write', 'read-only', 'inherit'),
  space: ref,
  sharing: { anyOf: [flag, object({ readers: array(principal), submitters: array(principal), controllers: array(principal) }, ['readers', 'submitters', 'controllers'])] },
  resource_refs: array(ref),
  work_room: refOrId,
  work_source: refOrId,
  origin_message_id: eventOrId,
  work_summary: text,
  private_work: flag,
  end_turn: flag,
}, ['engine', 'input']);
const publicOpenSessionInput = { ...openSessionInput, properties: { ...openSessionInput.properties, workspace: { anyOf: [ref, text] } } };
const configureSessionInput = object({ target: refOrId, work_summary: text }, ['target']);
const taskStepStatus = oneOf('pending', 'in_progress', 'waiting', 'done', 'blocked', 'skipped');
const taskStepInput = object({
  id: text,
  title: text,
  owner: principal,
  status: taskStepStatus,
  gate_hint: text,
  insert_before: text,
  note: text,
}, ['title']);
const taskStepUpdate = object({
  id: text,
  title: text,
  owner: principal,
  status: taskStepStatus,
  gate_hint: text,
  insert_before: text,
  note: text,
}, ['id']);
const taskGateInput = {
  anyOf: [
    { type: 'null' },
    object({
      kind: oneOf('user_approval'),
      stage_id: text,
      total: { type: 'integer', minimum: 1 },
      current: { type: 'integer', minimum: 0 },
      label: text,
      reason: text,
      locked: flag,
    }),
  ],
};
const updateTaskInput = object({
  room: roomOrId,
  task_id: text,
  title: text,
  intent: oneOf('inquiry', 'execute'),
  done_criteria: text,
  status: text,
  waiting_reason: text,
  gate: taskGateInput,
  release_message_id: eventOrId,
  source_kind: oneOf('user', 'task', 'mandate', 'autonomous'),
  mandate_id: text,
  mandate_version: integer,
  active_constraints: array(value),
  owner: principal,
  origin_message_id: eventOrId,
  live_summary: text,
  steps: array(taskStepInput),
  step_updates: array(taskStepUpdate),
  remove_step_ids: array(text),
  replace_steps: flag,
  clear: flag,
});

const createRoomOpeningMessage = {
  anyOf: [
    text,
    object({
      text,
      mentions: array(principal),
      references,
      attachments: array(refOrId),
    }, ['text']),
  ],
};

// Lean model-facing schema primitives (omit additionalProperties:false and empty required:[]
// while validateTool() still enforces full strict schemas via runtimeInputs).
const mObj = (properties, required) => ({
  type: 'object',
  properties,
  ...(required?.length ? { required } : {}),
});
const mRef = mObj({ kind: text, id: text, workspace_id: text, path: text }, ['kind']);
const mReadRef = mObj({ kind: text, id: text }, ['kind']);
const mExecRef = { type: 'string', description: 'Session/conversation id or 8-char prefix (omit for your sole active session in this room).' };
const mSecretTarget = mObj({
  kind: oneOf('hub_login', 'hub_register', 'hub_password', 'env', 'vault', 'model_api_key', 'file_env', 'session_input'),
  label: text,
  hub_url: text,
  connection_id: text,
  provider: text,
  base_url: text,
  model: text,
  name: text,
  activate: flag,
  workspace: text,
  path: text,
  session_id: text,
  request_id: text,
  control_version: integer,
  vault_id: text,
  vault_name: text,
  vault_category: text,
  vault_note: text,
}, ['kind']);
const mPromptOption = mObj({
  id: text,
  label: text,
  description: text,
  recommended: flag,
  tone: oneOf('default', 'primary', 'danger'),
}, ['id', 'label']);
const mPromptQuestion = mObj({
  id: text,
  label: text,
  mode: oneOf('single', 'multi', 'text', 'secret'),
  required: flag,
  allow_custom: flag,
  custom_placeholder: text,
  secret: flag,
  field: text,
  env_name: text,
  default_value: text,
  hint: text,
  options: array(mPromptOption),
}, ['id', 'label', 'mode']);
const mMessagePrompt = mObj({
  kind: oneOf('question', 'permission', 'confirm', 'secret'),
  title: text,
  description: text,
  submit_label: text,
  secret_target: mSecretTarget,
  questions: array(mPromptQuestion),
});
const mSendMessage = mObj({
  to: { type: 'string', description: 'Optional target Room id/name (omit to send to current Room).' },
  text: { type: 'string', description: 'Concise user-facing plain text (1–3 sentences). Server-enforced REQUIRED (non-empty) whenever attaching prompt or setting awaiting_reply:true — never leave text blank or hide the decision/question inside collapsed details.' },
  details: { type: 'string', description: 'Technical details / peer handoff (COLLAPSED by default in UI; NEVER put questions or decision lists awaiting the user inside details). Omit text for silent peer-only handoffs.' },
  attachments: array(text),
  references: array(mRef),
  mentions: array(text),
  reply_to: { type: 'string', description: 'Message #seq (e.g. "#8550") or id.' },
  task_id: { type: 'string', description: 'Optional 8-char task id (auto-bound when room has one active task).' },
  awaiting_reply: { type: 'boolean', description: 'Set true ONLY on genuine open-ended questions where you actually need the user’s reply to proceed (never on polite closings like "anything else?").' },
  surface_to_summon: { anyOf: [flag, text], description: 'Optional (non-Summon rooms): set true or a concise 1-sentence summary when a notification update (external event/alert, completed long job) should surface as a calm bubble in the main Summon room while the user is away. Blocking prompts/awaiting_reply surface automatically as live bubbles; set false to explicitly suppress.' },
  close_prompts: { type: 'array', items: { description: 'Message id/#seq or {message_id, reason?} of earlier open prompts in this room that have now been answered in prose or superseded.' }, description: 'Optional list of earlier open prompt message ids in this room to close cleanly as resolved/superseded.' },
  end_turn: { type: 'boolean', description: 'True to end turn after sending this non-empty message (never send an empty message for end_turn; default false).' },
  prompt: mMessagePrompt,
});
const mModel = mObj({
  mode: oneOf('follow_default', 'follow_connection', 'custom'),
  connection_id: text,
  id: text,
  thinking_level: text,
  purposes: { type: 'object', description: 'Optional per-purpose overrides: fast_read, task_observer, conversation, pi_session.' },
});
const mWakeupRule = mObj({
  kind: oneOf('room_base', 'event', 'time', 'recurring_time'),
  room: text,
  mode: oneOf('all', 'mentions'),
  message_count: { type: 'integer', minimum: 1 },
  type: text,
  author: text,
  ref: mRef,
  at: { type: 'string', description: 'Due ISO timestamp with time zone.' },
  scope: mRef,
  interval_ms: { type: 'integer', minimum: 1000 },
  note: { type: 'string', description: 'Optional context note for time reminders.' },
  expires_at: { type: 'string', description: 'Optional ISO expiry timestamp.' },
}, ['kind']);
const mStep = mObj({
  id: text,
  title: text,
  owner: text,
  status: taskStepStatus,
  gate_hint: text,
  insert_before: text,
  note: text,
});
const settingsActions = [
  'get',
  'update_profile',
  'update_ui_preferences',
  'import_local_subscription',
  'save_model_connection',
  'set_active_model',
  'remove_model_connection',
  'test_model_connection',
  'discover_model_choices',
  'start_model_oauth',
  'check_model_oauth',
  'cancel_model_oauth',
  'refresh_usage',
  'set_model_routing',
  'auto_recommend_models',
  'set_engine_enabled',
  'save_acp_engine',
  'remove_engine',
  'discover_engine_models',
  'check_work_engine',
  'probe_capabilities',
  'record_capability_memory',
  'scan_local_history',
  'list_env_keys',
  'delete_env_key',
];
const settingsSections = ['all', 'general', 'models', 'engines', 'secrets', 'wakeups', 'workspaces', 'hub', 'updates'];
const nullableBool = { anyOf: [flag, { type: 'null' }] };
const nullableInt = { anyOf: [integer, { type: 'null' }] };
const mSettingsInput = mObj({
  action: oneOf(...settingsActions),
  section: oneOf(...settingsSections),
  display_name: text,
  theme: oneOf('system', 'light', 'dark'),
  desktop_zoom: { type: 'integer', minimum: 50, maximum: 160 },
  desktop_font: { type: 'integer', minimum: 90, maximum: 160 },
  mobile_zoom: { type: 'integer', minimum: 50, maximum: 160 },
  mobile_font: { type: 'integer', minimum: 90, maximum: 160 },
  reset_display: flag,
  kind: oneOf('codex', 'grok', 'api'),
  connection_id: nullableText,
  name: text,
  provider: text,
  api: oneOf('openai-completions', 'openai-responses', 'anthropic-messages', 'openai-codex-responses'),
  base_url: text,
  model: text,
  thinking_level: nullableText,
  allow_no_key: flag,
  context_window: nullableInt,
  max_tokens: nullableInt,
  balance_path: text,
  balance_field: text,
  balance_currency: text,
  activate: flag,
  discover: flag,
  force: flag,
  work_style: oneOf('balanced', 'economy', 'deep'),
  role_routing: { type: 'object', description: 'Optional map of fast_read | task_observer | conversation | pi_session | reflection -> {connection_id?, model?, thinking_level?} or null.' },
  engine_routing: { type: 'object', description: 'Optional map of <engineId> -> {standard?, deep?, fast?} where each tier is {model?, effort?, when?} or null.' },
  search_routing: { type: 'object', description: 'Optional map of web_search | x_search -> {prefer?: string[], disable?: string[]} or null.' },
  merge: flag,
  apply: flag,
  engine_id: nullableText,
  command: text,
  args: { description: 'Optional ACP command arguments (string array or whitespace-separated string, default ["acp"]).' },
  summary: text,
  env_slots: array(text),
  enabled: nullableBool,
  fresh: flag,
  wake: flag,
  verify_vision: flag,
  env_name: text,
  capabilities: array(text),
  input_modalities: array(text),
  best_for: text,
  mcp_servers: array(text),
  tool_name: text,
  tool_path: text,
  tool_version: text,
  tool_status: oneOf('available', 'missing', 'remove'),
  tool_note: text,
  stage: oneOf('preview', 'deep'),
  sources: array(text),
  projects: array(value),
}, ['action']);
const settingsInput = object({
  action: oneOf(...settingsActions),
  section: oneOf(...settingsSections),
  display_name: text,
  theme: oneOf('system', 'light', 'dark'),
  desktop_zoom: { type: 'integer', minimum: 50, maximum: 160 },
  desktop_font: { type: 'integer', minimum: 90, maximum: 160 },
  mobile_zoom: { type: 'integer', minimum: 50, maximum: 160 },
  mobile_font: { type: 'integer', minimum: 90, maximum: 160 },
  reset_display: flag,
  kind: oneOf('codex', 'grok', 'api'),
  connection_id: nullableText,
  name: text,
  provider: text,
  api: oneOf('openai-completions', 'openai-responses', 'anthropic-messages', 'openai-codex-responses'),
  base_url: text,
  model: text,
  thinking_level: nullableText,
  allow_no_key: flag,
  context_window: nullableInt,
  max_tokens: nullableInt,
  balance_path: text,
  balance_field: text,
  balance_currency: text,
  activate: flag,
  discover: flag,
  force: flag,
  work_style: oneOf('balanced', 'economy', 'deep'),
  role_routing: { type: 'object', additionalProperties: true },
  engine_routing: { type: 'object', additionalProperties: true },
  search_routing: { anyOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }] },
  merge: flag,
  apply: flag,
  engine_id: nullableText,
  command: text,
  args: { anyOf: [array(text), text] },
  summary: text,
  env_slots: { anyOf: [array(text), text] },
  enabled: nullableBool,
  fresh: flag,
  wake: flag,
  verify_vision: flag,
  env_name: text,
  capabilities: array(text),
  input_modalities: array(text),
  best_for: text,
  mcp_servers: array(text),
  tool_name: text,
  tool_path: text,
  tool_version: text,
  tool_status: oneOf('available', 'missing', 'remove'),
  tool_note: text,
  stage: oneOf('preview', 'deep'),
  sources: array(text),
  projects: array(value),
}, ['action']);

// [name, description, modelInputSchema, validationSchema, toPlatformArgs?]
const definitions = [
  ['find', 'Find accessible objects (bot, room, event, file, session, wakeup, conversation, call, wait, workspace, engine, capability, knowledge, vault, tension, idea). Passing query with kind:"capability" performs unified goal-driven discovery across all tools, native capabilities, CLIs, MCPs, SKILL.md bodies, host living experience, and current room playbook. Omit scope on kind:"event" for cross-room search.',
    mObj({ kind: oneOf(...kinds), scope: mRef, query: text, cursor: text }, ['kind']),
    object({ kind: oneOf(...kinds), scope: ref, query: text, cursor: text }, ['kind'])],
  ['read', 'Read an object, history/output (session defaults to latest tail without cursor), file/attachment (supports viewing images directly), workspace file/dir (supports viewing PNG/JPEG/WebP/GIF images directly; put path/directory at top level, not inside ref), knowledge, capability, Bot folder, Room playbook ({kind:"room",id?}, path:"playbook.md"), host profile/experience ({kind:"user",id:"user"}, path:"host-profile.md"|"host-experience.md"), or engine file. Supports 8-char short ids and #seq.',
    mObj({ ref: mReadRef, path: text, directory: text, revision: { type: 'integer', minimum: 1 }, cursor: text, limit: { type: 'integer', minimum: 1, maximum: 100 } }, ['ref']),
    object({ ref, path: text, directory: text, revision: { type: 'integer', minimum: 1 }, cursor: text, limit: { type: 'integer', minimum: 1, maximum: 100 } }, ['ref'])],
  ['send', 'Publish a non-empty Room message (`message:{text?,details?,...}`). Omit `to` to send to current Room. Put concise user text in `text` (1–3 sentences); `details` is COLLAPSED by default for technical/peer handoffs (omit `text` for silent peer handoffs; NEVER hide user decisions/questions inside `details`). When genuinely waiting on the user to confirm/choose/approve, attach `prompt` (`confirm`/`permission`/`question`/`secret`) WITH 1–2 sentences of `text` (server-enforced non-empty `text` required); for genuine blocking open-text questions set `awaiting_reply:true` WITH non-empty `text` (never on polite closing remarks). Use `close_prompts` when earlier open prompts in this Room are already answered in prose or superseded. In non-Summon rooms, pass `surface_to_summon:true` (or a 1-sentence summary) for milestone deliveries, external event reports, or alerts while the user is away (pass `false` to suppress; blocking prompts/awaiting_reply surface automatically as live bubbles). Set `end_turn:true` when done with tools this turn.',
    mObj({ message: mSendMessage }, ['message']),
    object({ to: roomOrId, ...roomMessageFields }),
    sendPlatformArgs],
  ['save_file', 'Save UTF-8 text or copy a File/Workspace source into a Room, Workspace, knowledge ({kind:"knowledge",id:"shared"}), Bot/capability/engine folder, or host profile ({kind:"user",id:"user"}, path:"host-profile.md", lead/EggBot only). Use record_memory (not save_file) for project playbooks and host-experience.md. Never write secrets.',
    mObj({
      space: mRef,
      path: text,
      content_or_source: { description: 'UTF-8 string, {text}, or {source:{kind:"file"|"workspace",id},path?}.' },
      revision: integer,
      sources: array(mRef),
    }, ['space', 'path', 'content_or_source']),
    object({
      space: ref,
      path: text,
      content_or_source: { anyOf: [
        text,
        object({ text }, ['text']),
        object({ source: object({ kind: oneOf('file'), id: text }, ['kind', 'id']) }, ['source']),
        object({ source: object({ kind: oneOf('workspace'), id: text }, ['kind', 'id']), path: text }, ['source', 'path']),
      ] },
      revision: integer,
      sources: array(ref),
    }, ['space', 'path', 'content_or_source'])],
  ['create_bot', 'Create a standalone Bot folder (name, public_duty, instructions, optional model, role_id, env_slots).',
    mObj({ name: text, public_duty: text, instructions: text, model: mModel, role_id: oneOf(...roleIds), env_slots: array(text) }, ['name']),
    object({ name: text, public_duty: text, instructions: text, model, role_id: oneOf(...roleIds), env_slots: array(text) }, ['name'])],
  ['configure_bot', 'Update a Bot configuration (including paper avatar color/shape) at its current revision.',
    mObj({
      bot: text,
      revision: integer,
      name: text,
      public_duty: text,
      instructions: text,
      model: mModel,
      enabled: flag,
      role_id: oneOf(...roleIds, null),
      env_slots: array(text),
      avatar: { description: 'Optional paper avatar color id/hex string (e.g. "violet", "#867399") or {color?, shape?, secondary?, ink?, paper?, image?}.' },
    }, ['bot', 'revision']),
    object({
      bot: refOrId,
      revision: integer,
      name: text,
      public_duty: text,
      instructions: text,
      model,
      enabled: flag,
      role_id: oneOf(...roleIds, null),
      env_slots: array(text),
      avatar: { anyOf: [
        text,
        object({
          color: text,
          shape: text,
          secondary: text,
          ink: text,
          paper: text,
          image: nullableText,
        }),
      ] },
    }, ['bot', 'revision'])],
  ['create_room', 'Create a Room with members, optional title, workspace, lead_bot, origin_room, initiative_policy, room_presentation, and opening_message.',
    mObj({
      members: array(text),
      title: text,
      mode: oneOf('group', 'direct'),
      workspace: text,
      lead_bot: text,
      origin_room: text,
      initiative_policy: oneOf('important_only', 'ambient', 'off'),
      room_presentation: oneOf('work', 'companion'),
      opening_message: { description: 'Opening text string, or {text, mentions?, references?, attachments?}.' },
      skip_welcome: flag,
      auto_title: flag,
    }, ['members']),
    object({
      members: array(principal),
      title: text,
      mode: oneOf('group', 'direct'),
      workspace: refOrId,
      lead_bot: { anyOf: [typedRef('bot'), text] },
      origin_room: roomOrId,
      initiative_policy: oneOf('important_only', 'ambient', 'off'),
      room_presentation: oneOf('work', 'companion'),
      opening_message: createRoomOpeningMessage,
      skip_welcome: flag,
      auto_title: flag,
    }, ['members'])],
  ['configure_room', 'Update Room title, membership, pins, initiative_policy, room_presentation, or project workspace at its current revision (omit room for current Room).',
    mObj({ room: text, revision: integer, title: text, workspace: nullableText, initiative_policy: oneOf('important_only', 'ambient', 'off'), room_presentation: oneOf('work', 'companion'), add_members: array(text), remove_members: array(text), pin_add: array(mRef), pin_remove: array(mRef) }, ['revision']),
    object({ room: refOrId, revision: integer, title: text, workspace: { anyOf: [ref, text, { type: 'null' }] }, initiative_policy: oneOf('important_only', 'ambient', 'off'), room_presentation: oneOf('work', 'companion'), add_members: array(principal), remove_members: array(principal), pin_add: array(ref), pin_remove: array(ref) }, ['revision'])],
  ['open_session', 'Open an async work Session ("pi" for lightweight multi-step tasks/checks/scripts/docs, "exec" for one-shot shell/script, or any available session tool id in workbench_static.tools). Room and active task bind automatically. Pass tier:"fast"|"standard"|"deep" (default "standard"; for "pi", use "fast" for pure mechanical checks/verifications or "standard" for general lightweight tasks). Pass resource_refs:[{kind:"file",id} | {kind:"workspace_file",workspace_id,path}] to natively hand off images, screenshots, reference art, video, audio, or PDFs directly to the work engine (Codex receives native localImage/localAudio; ACP receives native image blocks; AGY gets read-only --add-dir paths), access:"read" when read-only, concise Chinese work_summary, and end_turn:true when done dispatching.',
    mObj({
      engine: { type: 'string', description: '"pi", "exec", or workbench_static.tools id.' },
      tier: { type: 'string', enum: ['fast', 'standard', 'deep'], description: 'Optional execution tier: "fast" (lightweight check/cleanup), "standard" (default), or "deep" (complex multi-file engineering; external engines only).' },
      input: { description: 'For exec: inline command string, {shell:"<cmd>", env?, api_grants?, timeout_sec?}, {node:"<utf8 JS source>", env?, api_grants?, args?, stdin?} (preferred for JS snippets to bypass PowerShell quoting), or {script:"scripts/<file>.mjs", env?, api_grants?} for Bot files. For work engines/pi: prompt string or payload object.' },
      env: { description: 'Optional per-session structured env bindings (works for both exec and external work engines): array of Vault env names ["VAR"] or map { TARGET_ENV: "{{vault:<id>.<key>}}" | "VAULT_ENV_NAME" }. Preferred over splicing secrets into source code.' },
      api_grants: { description: 'Optional local HTTP Secret Broker grants (preferred for HTTP APIs like OpenAI/GitHub/Webhooks on both exec and external work engines — child processes never receive the real key): { ALIAS: { vault: "{{vault:<id>.<key>}}", upstream: "https://api.example.com/v1", auth?: "bearer"|"header"|"basic"|"query", header_name?, header_prefix?, query_param?, username?, env_url?, env_token? } }.' },
      workspace: { type: 'string', description: 'Workspace id/name or host path.' },
      access: oneOf('read', 'write'),
      task_id: { type: 'string', description: 'Optional 8-char task id (auto-bound when room has one active task).' },
      release_message_id: { type: 'string', description: 'Optional user message id in this Room that explicitly releases a locked stage gate.' },
      resource_refs: { type: 'array', items: mRef, description: 'Optional file/workspace_file refs (images, screenshots, reference art, audio/video/PDF) handed off natively or as read-only host paths to the work engine.' },
      work_summary: text,
      end_turn: { type: 'boolean', description: 'True to end turn immediately and wait for async receipt (default false).' },
    }, ['engine', 'input']),
    publicOpenSessionInput],
  ['configure_session', 'Update work_summary on a Session.',
    mObj({ target: text, work_summary: text }, ['target']),
    configureSessionInput],
  ['update_task', 'Create or update a top-level Room Goal and its macro roadmap stages (omit room for current Room). Supports parallel top-level goals; steps represent macro stages and merge/upsert by id by default (pass remove_step_ids or replace_steps:true only to explicitly delete/replace stages). Room Lead (Steward) or User updates goals/gates directly; when a specialist calls update_task, the update is placed into the room Task Staging Pool for the Room TaskObserver fast-read to absorb minor progress or escalate major goal/stage changes to the Room Lead. Core statuses: active | waiting | completed | cancelled. Once gate.locked=true, bots cannot unlock until the User clicks Continue or replies/confirms in chat.',
    mObj({
      room: { type: 'string', description: 'Optional Room id/name (omit for current Room).' },
      task_id: { type: 'string', description: 'Optional 8-char goal id (omit to update sole active goal or create a new parallel goal with title).' },
      title: text,
      intent: oneOf('inquiry', 'execute'),
      done_criteria: text,
      status: { type: 'string', description: '"active" | "waiting" | "completed" | "cancelled".' },
      waiting_reason: { type: 'string', description: 'Optional concise reason when status is "waiting".' },
      gate: { anyOf: [{ type: 'null' }, mObj({ kind: oneOf('user_approval'), stage_id: text, total: integer, current: integer, label: text, reason: text, locked: flag })], description: 'Optional platform-enforced user confirmation gate (Steward/User only: pass {locked:true, reason} to lock a stage checkpoint; once locked, bots cannot unlock unless the User confirms in UI or explicitly approves in chat and you attach release_message_id).' },
      release_message_id: { type: 'string', description: 'Optional user message id in this Room that explicitly approves releasing a locked stage gate (verified atomically by platform).' },
      active_constraints: { type: 'array', items: value, description: 'Optional active user constraints for this goal (updates goal_revision).' },
      owner: text,
      live_summary: text,
      steps: array(mStep),
      step_updates: array(mStep),
      remove_step_ids: { type: 'array', items: text, description: 'Optional stage ids to explicitly remove.' },
      replace_steps: { type: 'boolean', description: 'Set true only when intentionally replacing the entire stage list (default false = upsert by id).' },
      clear: flag,
    }),
    updateTaskInput,
    updateTaskPlatformArgs],
  ['send_input', 'Send input to a Session or Conversation. Choose kind carefully: "reply" ONLY answers a pending protocol prompt listed in pending_requests (pass request_id when multiple); "steer" intervenes on an active running session (for engines with steer_mode:"queued_or_interrupt" such as agy/acp, normal steer queues until the current turn finishes — pass interrupt:true to immediately abort the current turn and redirect in place); "next" resumes a finished resumable session (can_continue:true). Pass resource_refs:[{kind:"file",id} | {kind:"workspace_file",workspace_id,path}] to attach new images, screenshots, or reference media. Omit target to act on your sole active/resumable session in this room; pass end_turn:true when done dispatching.',
    mObj({ target: mExecRef, kind: oneOf('reply', 'steer', 'next'), input: value, resource_refs: { type: 'array', items: mRef, description: 'Optional new file/workspace_file refs (images, screenshots, media) to attach to this steer/next input.' }, release_message_id: { type: 'string', description: 'Optional user message id that releases a locked stage gate for write-capable next/steer.' }, acknowledge_goal_revision: flag, request_id: text, interrupt: flag, control_version: integer, end_turn: { type: 'boolean', description: 'True to end turn immediately and wait for async receipt (default false).' } }, ['kind', 'input']),
    object({ target: executionRefOrId, kind: oneOf('reply', 'steer', 'next'), input: value, resource_refs: array(ref), release_message_id: eventOrId, acknowledge_goal_revision: flag, request_id: text, interrupt: flag, control_version: integer, end_turn: flag }, ['kind', 'input'])],
  ['stop_session', 'Interrupt the current in-flight run, turn, or process for the selected scope (omit target for your sole active session in this room).',
    mObj({ target: mExecRef, control_version: integer, scope: oneOf('target', 'target_and_owned_calls') }),
    object({ target: executionRefOrId, control_version: integer, scope: oneOf('target', 'target_and_owned_calls') })],
  ['set_wakeup', 'Create, update, or remove (remove:true) an event subscription or time reminder. For a time reminder in the current Room, pass subscription:"new", event_or_time:{kind:"time", at:"2026-12-02T10:00:00+08:00"} (bot defaults to self and scope defaults to current Room).',
    mObj({ bot: text, subscription: { description: '"new", wakeup id, or {id, revision} to update/remove.' }, event_or_time: mWakeupRule, enabled: flag, remove: flag }),
    object({ bot: refOrId, event_or_time: { anyOf: [...subscriptionRules, object({ kind: oneOf('time'), ...timeFields, interval_ms: interval }, ['kind', 'at'])] }, id: text, revision: integer, enabled: flag, remove: flag }),
    wakeupPlatformArgs],
  ['configure_workspace', 'Register, update, or delete a local host workspace directory.',
    mObj({ id: text, revision: integer, name: text, path: text, write: flag, remove: flag }),
    object({ id: text, revision: integer, name: text, path: text, write: flag, remove: flag })],
  ['record_memory', 'Upsert or remove a [topic]-slotted memory entry atomically (same topic overwrites in place, never stacks duplicates; rejects entries over limit instead of silently truncating). Default scope:"room" writes to the current Room’s Project Playbook (shared by all members in this Room and auto-mounted to work engines via SUMMON_PROJECT_MEMORY_FILE — omit `room` in the current Room, or pass a Room name / 8-char short id cross-room). Global scopes ("host_experience" for cross-project host/tool lessons, "host_profile" for user identity/redlines) are restricted to Room Leads (group-lead) and EggBot. Keep entries concise (<=320 chars; save long guides via save_file and leave a 1-sentence pointer here). Never write secrets.',
    mObj({
      scope: { ...oneOf('room', 'host_experience', 'host_profile'), description: 'Default "room" (current Room Project Playbook). "host_experience" and "host_profile" are global (lead/EggBot only).' },
      room: { type: 'string', description: 'Optional Room name or 8-char short id when scope="room" (omit to bind current Room automatically).' },
      topic: { type: 'string', description: 'Stable lowercase topic slug (1–48 chars, e.g. "pvp-server-prod", "hand-card-nodes", "work-engine-policy"). Reusing a topic overwrites that slot in place.' },
      section: { type: 'string', description: 'Optional section name (room: 项目基线与现状 | 生效口径与红线 | 实操避坑与探针口径; host_experience: 用户取向与资源原则 | 工具实操与避坑经验; host_profile: 身份与沟通偏好 | 通用工程与交互红线 | 通知与上浮偏好).' },
      text: { type: 'string', description: 'Concise assertion (<=320 chars for room/host_experience, <=240 chars for host_profile). Omit when remove:true.' },
      replaces: { type: 'string', description: 'Optional substring to upgrade/replace a legacy unslotted bullet.' },
      remove: { type: 'boolean', description: 'Set true to remove this topic slot.' },
    }, ['topic']),
    object({
      scope: oneOf('room', 'host_experience', 'host_profile'),
      room: roomOrId,
      topic: text,
      section: text,
      text,
      replaces: text,
      remove: flag,
    }, ['topic']),
    recordMemoryPlatformArgs],
  ['manage_settings', 'Inspect or update host settings via natural language: general profile & UI theme/zoom/font, chat model connections & local subscription import & OAuth login & usage refresh, chat/tool/search model routing (role_routing, engine_routing, search_routing) & AI auto-recommend, tool enable/disable/model discovery/self-check/capability probe, objective host capability inventory (record_capability_memory: record real local CLIs via tool_name, save verified engine capabilities via engine_id, or trigger local discovery via discover:true — use record_memory for living playbooks/experience), read-only local AI history scan (scan_local_history stage:"preview"|"deep"), and encrypted Vault env key names (never pass plaintext API keys or passwords; use send.prompt kind:"secret" for secrets).',
    mSettingsInput,
    settingsInput],
  ['manage_hub', 'Inspect or manage this host’s connection to the Summon Cloud Relay Hub (status | login | register | disconnect | rename_node | delete_node | list_devices | revoke_device).',
    mObj({ action: oneOf('status', 'login', 'register', 'disconnect', 'rename_node', 'delete_node', 'list_devices', 'revoke_device'), username: text, password: text, invite_code: text, display_name: text, node_name: text, hub_url: text, node_id: text, device_id: text }, ['action']),
    object({ action: oneOf('status', 'login', 'register', 'disconnect', 'rename_node', 'delete_node', 'list_devices', 'revoke_device'), username: text, password: text, invite_code: text, display_name: text, node_name: text, hub_url: text, node_id: text, device_id: text }, ['action'])],
  ['manage_update', 'Check, download, or schedule an unattended Summon Bot self-update on this host (status | check | download | install).',
    mObj({ action: oneOf('status', 'check', 'download', 'install'), source: oneOf('auto', 'local', 'github'), expected_commit: text, room: text, force: flag, drain_timeout_ms: integer }, ['action']),
    object({ action: oneOf('status', 'check', 'download', 'install'), source: oneOf('auto', 'local', 'github'), expected_commit: text, room: roomOrId, force: flag, drain_timeout_ms: integer }, ['action'])],
  ['manage_webhooks', 'Manage Room inbound webhooks reachable via Cloud Relay Hub (/h/<short_id>, with offline queue & auto-replay) and local gateway (list | create | update | rotate | delete | test | logs). Omit room for current Room. create/rotate automatically sync url & token into Credentials Vault as {{vault:webhook_<short_id>.url}} and {{vault:webhook_<short_id>.token}}.',
    mObj({
      action: oneOf('list', 'create', 'update', 'rotate', 'delete', 'test', 'logs'),
      room: { type: 'string', description: 'Optional Room id/name (omit for current Room).' },
      webhook_id: { type: 'string', description: 'Webhook id, short_id, or unique prefix (required for update/rotate/delete/test/logs).' },
      revision: integer,
      name: text,
      mode: oneOf('notify', 'event'),
      bot_id: nullableText,
      push_apns: flag,
      enabled: flag,
      instructions: text,
      payload: { description: 'Optional custom JSON object or text payload for action:"test".' },
      limit: { type: 'integer', minimum: 1, maximum: 50 },
    }, ['action']),
    object({
      action: oneOf('list', 'create', 'update', 'rotate', 'delete', 'test', 'logs'),
      room: roomOrId,
      webhook_id: text,
      revision: integer,
      name: text,
      mode: oneOf('notify', 'event'),
      bot_id: { anyOf: [refOrId, { type: 'null' }] },
      push_apns: flag,
      enabled: flag,
      instructions: text,
      payload: value,
      limit: { type: 'integer', minimum: 1, maximum: 50 },
    }, ['action'])],
  ['manage_field', 'Interact with the shared attention-field, silent platform-ideas, and desensitized recent-pulse signals: post lightweight tensions (with unambiguous subject anchor), CAS claim/release/transfer final delivery_owner, claim/contribute sub-steps (without locking delivery_owner), resolve/dismiss tensions, record_idea silently, or emit a desensitized shared signal.',
    mObj({
      action: oneOf('post', 'claim_delivery', 'release_delivery', 'transfer_delivery', 'claim_step', 'contribute_step', 'resolve', 'dismiss', 'record_idea', 'signal'),
      id: text,
      revision: integer,
      domain: oneOf('host.onboarding', 'capability', 'external.watch', 'personal.rhythm', 'team.reflect', 'room.work'),
      tension_type: oneOf('cognitive', 'action', 'interaction'),
      subject: { type: 'string', description: 'Unambiguous object anchor (e.g. "account:codex-work", "xai:tibo-reset", "room:<id>:<topic>").' },
      summary: text,
      visibility: oneOf('domain_private', 'shared_signal'),
      room_id: text,
      origin_message_id: text,
      deliverable: text,
      task_id: text,
      goal_id: text,
      goal_revision: integer,
      wait_reason: text,
      reactivation_conditions: array(text),
      owner_hint: text,
      to_bot_id: text,
      step_key: text,
      step_status: oneOf('claimed', 'done', 'released'),
      artifact_refs: array(mRef),
      needs_external_check: flag,
      check_hint: text,
      expires_in_hours: number,
      energy: number,
      evidence_refs: array(mObj({ kind: oneOf('user_message', 'user_action', 'external_event', 'tool_result', 'test_result', 'engine_receipt'), id: text, at: text }, ['kind', 'id'])),
      resolution: text,
      title: text,
      suggested_action: text,
      blocked_by: array(text),
      abandon_if: array(text),
      linked_goal_id: text,
      mandate_ref: text,
      tag: text,
      ttl_hours: number,
    }, ['action']),
    object({
      action: oneOf('post', 'claim_delivery', 'release_delivery', 'transfer_delivery', 'claim_step', 'contribute_step', 'resolve', 'dismiss', 'record_idea', 'signal'),
      id: text,
      revision: integer,
      domain: oneOf('host.onboarding', 'capability', 'external.watch', 'personal.rhythm', 'team.reflect', 'room.work'),
      tension_type: oneOf('cognitive', 'action', 'interaction'),
      subject: text,
      summary: text,
      visibility: oneOf('domain_private', 'shared_signal'),
      room_id: roomOrId,
      origin_message_id: eventOrId,
      deliverable: text,
      task_id: text,
      goal_id: text,
      goal_revision: integer,
      wait_reason: text,
      reactivation_conditions: array(text),
      owner_hint: { anyOf: [typedRef('bot'), text] },
      to_bot_id: { anyOf: [typedRef('bot'), text] },
      step_key: text,
      step_status: oneOf('claimed', 'done', 'released'),
      artifact_refs: array(ref),
      needs_external_check: flag,
      check_hint: text,
      expires_in_hours: number,
      energy: number,
      evidence_refs: array(object({ kind: oneOf('user_message', 'user_action', 'external_event', 'tool_result', 'test_result', 'engine_receipt'), id: text, at: text }, ['kind', 'id'])),
      resolution: text,
      title: text,
      suggested_action: text,
      blocked_by: array(text),
      abandon_if: array(text),
      linked_goal_id: text,
      mandate_ref: text,
      tag: text,
      ttl_hours: number,
    }, ['action'])],
  ['web_search', 'Isolated real-time search on the open web or X (Twitter) using host native search connections (no custom tools mixed in, returns exact connection receipt). Pass optional connection (id or name) to pin a specific account — when pinned, errors return directly without silently spending another account’s quota.',
    mObj({
      query: { type: 'string', description: 'Search query string.' },
      source: oneOf('web', 'x'),
      connection: { type: 'string', description: 'Optional model connection id/name to pin (when specified, failures never silently fall over to other connections).' },
      recency: { type: 'string', description: 'Optional time window hint (e.g. "24h", "7d", "30d", "this week").' },
      max_results: { type: 'integer', minimum: 1, maximum: 10 },
    }, ['query']),
    object({
      query: text,
      source: oneOf('web', 'x'),
      connection: text,
      recency: text,
      max_results: { type: 'integer', minimum: 1, maximum: 10 },
    }, ['query'])],
];

export const tools = Object.freeze(definitions.map(([name, description, inputSchema, _validationSchema, toPlatformArgs]) =>
  Object.freeze({ name, description, inputSchema, toPlatformArgs })));
export const toolNames = Object.freeze(tools.map(tool => tool.name));
const byName = new Map(tools.map(tool => [tool.name, tool]));
const runtimeInputs = new Map(definitions.map(([name, _description, _inputSchema, validationSchema]) => [name, validationSchema]));
export const readTools = new Set(['find', 'read']);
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

function validateAgainst(schema, input, path = '') {
  const at = path || 'arguments';
  if (schema.anyOf) {
    const errs = [];
    for (const item of schema.anyOf) {
      const err = validateAgainst(item, input, path);
      if (!err) return null;
      errs.push(err);
    }
    if (input && typeof input === 'object' && !Array.isArray(input) && typeof input.kind === 'string') {
      const allowedKinds = schema.anyOf.flatMap(item => item?.properties?.kind?.enum || []);
      if (allowedKinds.length && !allowedKinds.includes(input.kind)) {
        return `${path ? `${path}.kind` : 'kind'} expected one of [${[...new Set(allowedKinds)].join(', ')}], got ${JSON.stringify(input.kind)}`;
      }
    }
    return errs[0] || `${at} did not match any allowed format`;
  }
  if (schema.enum) {
    return schema.enum.includes(input) ? null : `${at} expected one of [${schema.enum.join(', ')}], got ${JSON.stringify(input)}`;
  }
  switch (schema.type) {
    case 'object': {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return `${at} must be an object`;
      for (const key of schema.required || []) {
        if (!Object.hasOwn(input, key)) return `missing required field "${path ? `${path}.${key}` : key}"`;
      }
      for (const key of Object.keys(input)) {
        const childPath = path ? `${path}.${key}` : key;
        if (schema.properties && Object.hasOwn(schema.properties, key)) {
          const err = validateAgainst(schema.properties[key], input[key], childPath);
          if (err) return err;
        } else if (schema.additionalProperties !== true) {
          return `unknown field "${childPath}"`;
        }
      }
      return null;
    }
    case 'array': {
      if (!Array.isArray(input)) return `${at} must be an array`;
      if (input.length > 1000) return `${at} exceeds max length 1000`;
      for (let i = 0; i < input.length; i++) {
        const err = validateAgainst(schema.items, input[i], `${path}[${i}]`);
        if (err) return err;
      }
      return null;
    }
    case 'integer':
      return Number.isSafeInteger(input) && input >= schema.minimum && input <= (schema.maximum ?? Number.MAX_SAFE_INTEGER)
        ? null
        : `${at} must be an integer >= ${schema.minimum}${schema.maximum != null ? ` and <= ${schema.maximum}` : ''}`;
    case 'number':
      return typeof input === 'number' && Number.isFinite(input) ? null : `${at} must be a finite number`;
    case 'string': return typeof input === 'string' ? null : `${at} must be a string`;
    case 'boolean': return typeof input === 'boolean' ? null : `${at} must be a boolean`;
    case 'null': return input === null ? null : `${at} must be null`;
    default: return null;
  }
}

export function validateTool(name, args) {
  const tool = byName.get(name);
  if (!tool) reject('tool_not_found', 'Unknown platform tool', 404);
  const schema = runtimeInputs.get(name) ?? tool.inputSchema;
  const err = validateAgainst(schema, args);
  if (err) reject('invalid_arguments', `Invalid arguments for ${name}: ${err}`);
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
