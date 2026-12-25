import { updateTaskPlatformArgs, wakeupPlatformArgs } from './contract-arguments.mjs';
import {
  array, eventOrId, flag, integer, mObj, mRef, object, oneOf, principal,
  ref, refOrId, roomOrId, text, typedRef, value,
} from './contract-schema.mjs';

const executionRef = object({ kind: oneOf('session', 'conversation'), id: text }, ['kind', 'id']);
const executionRefOrId = { anyOf: [executionRef, text] };
const mExecRef = { type: 'string', description: 'Session/conversation id or 8-char prefix (omit for your sole active session in this room).' };

const sessionEngine = { type: 'string', description: 'Execution engine: "pi" (lightweight multi-step task, log/status/CI check, one-off script, or doc synthesis), "exec" (deterministic one-shot shell or Bot script), or any available session tool id listed in workbench_static.tools (e.g. "agy", "codex", "opencode", "claude-code", "grok-build", or custom ACP tools).' };
const sessionWorkspace = { ...text, description: 'Optional working directory (cwd) override: a workspace id ("room" / ws-room-<id> for this Room’s default workspace, an attached project workspace id, or any absolute host directory path). When omitted, defaults to the Room’s primary attached project workspace if configured, otherwise the Room’s default workspace. Both the Room default workspace and all attached workspaces are always mounted and open to Pi and work engines.' };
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
  sample_scope: flag,
  first_feedback_point: text,
  expected_goal_revision: integer,
  goal_revision: integer,
  stop_epoch: integer,
  sandbox: oneOf('danger-full-access', 'workspace-write', 'read-only', 'inherit'),
  space: ref,
  sharing: { anyOf: [flag, object({ readers: array(principal), submitters: array(principal), controllers: array(principal) }, ['readers', 'submitters', 'controllers'])] },
  resource_refs: array(ref),
  work_room: refOrId,
  work_source: refOrId,
  origin_message_id: eventOrId,
  work_summary: text,
  exclusive_resource: text,
  private_work: flag,
  delivery_mode: oneOf('public', 'silent'),
  end_turn: flag,
}, ['engine', 'input']);
const publicOpenSessionInput = { ...openSessionInput, properties: { ...openSessionInput.properties, workspace: { anyOf: [ref, text] } } };
const configureSessionInput = object({ target: refOrId, work_summary: text }, ['target']);

const taskStepStatus = oneOf('pending', 'in_progress', 'waiting', 'done', 'blocked', 'skipped');

function stepFields(owner) {
  return {
    id: text,
    title: text,
    owner,
    status: taskStepStatus,
    gate_hint: text,
    insert_before: text,
    note: text,
  };
}

const taskStepInput = object(stepFields(principal), ['title']);
const taskStepUpdate = object(stepFields(principal), ['id']);
const mStep = mObj(stepFields(text));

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
  waiting_on: { anyOf: [{ type: 'null' }, oneOf('user', 'team', 'external')] },
  gate: taskGateInput,
  release_message_id: eventOrId,
  source_kind: oneOf('user', 'task', 'mandate', 'autonomous'),
  mandate_id: text,
  mandate_version: integer,
  active_constraints: array(value),
  execution_preferences: { type: 'object', additionalProperties: true },
  rejected_routes: array(value),
  owner: principal,
  origin_message_id: eventOrId,
  live_summary: text,
  first_feedback_point: text,
  reopen_reason: text,
  rejected_artifact_version: text,
  rejection_reason: text,
  user_message_id: eventOrId,
  user_adopted: flag,
  steps: array(taskStepInput),
  step_updates: array(taskStepUpdate),
  remove_step_ids: array(text),
  replace_steps: flag,
  ack_notice_ids: array(text),
  ack_notices_before: text,
  clear: flag,
});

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

export const workTools = [
  ['open_session', 'Open an async work Session ("pi" for lightweight multi-step tasks/checks/scripts/docs, "exec" for one-shot shell/script, or any available session tool id in workbench_static.tools). Room and active task bind automatically. Pass tier:"fast"|"standard"|"deep" (default "standard"; for "pi", use "fast" for pure mechanical checks/verifications or "standard" for general lightweight tasks). Pass resource_refs:[{kind:"file",id} | {kind:"workspace_file",workspace_id,path}] to natively hand off images, screenshots, reference art, video, audio, or PDFs directly to the work engine (Codex receives native localImage/localAudio; ACP receives native image blocks; AGY gets read-only --add-dir paths), access:"read" when read-only, concise Chinese work_summary, and end_turn:true when done dispatching.',
    mObj({
      engine: { type: 'string', description: '"pi", "exec", or workbench_static.tools id.' },
      tier: { type: 'string', enum: ['fast', 'standard', 'deep'], description: 'Optional execution tier: "fast" (lightweight check/cleanup), "standard" (default), or "deep" (complex multi-file engineering; external engines only).' },
      input: { description: 'For exec: inline command string, {shell:"<cmd>", env?, api_grants?, timeout_sec?}, {node:"<utf8 JS source>", env?, api_grants?, args?, stdin?} (preferred for JS snippets to bypass PowerShell quoting), or {script:"scripts/<file>.mjs", env?, api_grants?} for Bot files. Pass structured exec payloads directly as an input object (put {node:"..."} / {shell:"..."} in the object, not hand-written as a JSON text string). For work engines/pi: prompt string or payload object.' },
      env: { description: 'Optional per-session structured env bindings (works for both exec and external work engines): array of Vault env names ["VAR"] or map { TARGET_ENV: "{{vault:<id>.<key>}}" | "VAULT_ENV_NAME" }. Preferred over splicing secrets into source code.' },
      api_grants: { description: 'Optional local HTTP Secret Broker grants (preferred for HTTP APIs like OpenAI/GitHub/Webhooks on both exec and external work engines — child processes never receive the real key): { ALIAS: { vault: "{{vault:<id>.<key>}}", upstream: "https://api.example.com/v1", auth?: "bearer"|"header"|"basic"|"query", header_name?, header_prefix?, query_param?, username?, env_url?, env_token? } }.' },
      workspace: { type: 'string', description: 'Workspace id/name or host path.' },
      access: oneOf('read', 'write'),
      task_id: { type: 'string', description: 'Optional 8-char task id (auto-bound when room has one active task).' },
      release_message_id: { type: 'string', description: 'Optional user message id in this Room that explicitly releases a locked stage gate.' },
      source_kind: { type: 'string', enum: ['user', 'task', 'mandate', 'autonomous'], description: 'Optional execution source ("mandate" when running under a confirmed standing mandate).' },
      mandate_id: { type: 'string', description: 'Active standing mandate id when executing authorized autonomous/mandate work.' },
      mandate_version: { type: 'integer', description: 'Confirmed version of the standing mandate.' },
      experiment_id: { type: 'string', description: 'Prepared experiment_id returned by summon_manage_field({action:"prepare_experiment"}). Transitions prepared -> running upon launch.' },
      resource_refs: { type: 'array', items: mRef, description: 'Optional file/workspace_file refs (images, screenshots, reference art, audio/video/PDF) handed off natively or as read-only host paths to the work engine.' },
      work_summary: text,
      exclusive_resource: { type: 'string', description: 'Optional short tag for a genuinely mutually-exclusive write resource (e.g. "ue5-project", "recording-window") held by this session until it finishes, so teammates and the supervisor distinguish necessary serialization from idle capacity.' },
      first_feedback_point: { type: 'string', description: 'Optional first observable milestone or artifact worth checking before full-scale expansion.' },
      sample_scope: { type: 'boolean', description: 'Set true for a bounded local prototype/sample that can run while a broad engineering proposal is under review.' },
      expected_goal_revision: { type: 'integer', description: 'Optional goal_revision this launch is based on (fails cleanly if goal changed since).' },
      end_turn: { type: 'boolean', description: 'True to end turn immediately and wait for async receipt (default false).' },
    }, ['engine', 'input']),
    publicOpenSessionInput],
  ['configure_session', 'Update work_summary on a Session.',
    mObj({ target: text, work_summary: text }, ['target']),
    configureSessionInput],
  ['update_task', 'Create or update a top-level Room Goal and its macro roadmap stages (omit room for current Room). Supports parallel top-level goals; steps represent macro stages and merge/upsert by id by default (pass remove_step_ids or replace_steps:true only to explicitly delete/replace stages). Room Lead (Steward) or User updates goals/gates directly; when a specialist calls update_task, the request is persisted into the room Task Governance Queue for the Room Lead (Steward) and Supervisor to review rather than blocking execution. Core statuses: active | waiting | completed | cancelled (pair waiting with waiting_on: "user" | "team" | "external"). Stage gates are soft reminders (never hard 409 execution locks); Steward can advance/clear freely or pass release_message_id when user replies.',
    mObj({
      room: { type: 'string', description: 'Optional Room id/name (omit for current Room).' },
      task_id: { type: 'string', description: 'Optional 8-char goal id (omit to update sole active goal or create a new parallel goal with title).' },
      title: text,
      intent: oneOf('inquiry', 'execute'),
      done_criteria: text,
      status: { type: 'string', description: '"active" | "waiting" | "completed" | "cancelled".' },
      waiting_reason: { type: 'string', description: 'Optional concise reason when status is "waiting".' },
      waiting_on: { anyOf: [{ type: 'null' }, oneOf('user', 'team', 'external')], description: 'Who this waiting goal is waiting on: "user" (suppresses idle nudges until user acts), "team" (monitored), or "external" (monitored).' },
      gate: { anyOf: [{ type: 'null' }, mObj({ kind: oneOf('user_approval'), stage_id: text, total: integer, current: integer, label: text, reason: text, locked: flag })], description: 'Optional soft user-confirmation checkpoint marker (Steward/User only; reminds Steward and team without hard-locking work sessions; pass null or release_message_id to clear).' },
      release_message_id: { type: 'string', description: 'Optional user message id in this Room that confirms/releases a checkpoint.' },
      active_constraints: { type: 'array', items: value, description: 'Optional active user quality/scope constraints for this goal (updates goal_revision).' },
      execution_preferences: { type: 'object', description: 'Optional 4 independent structured execution preference slots (updating one slot never overwrites others or bumps goal_revision): { speed?, engine?, parallelism?, delivery_cadence? } where each value is string | { value, source_message_id?, scope?, expires_at? } | null.' },
      rejected_routes: { type: 'array', items: value, description: 'Optional rejected technical routes/base assets to persist against regression: [{ route, scope?, reason?, reconsider_if?, source_message_id?, remove? }].' },
      owner: text,
      live_summary: text,
      first_feedback_point: text,
      reopen_reason: text,
      rejected_artifact_version: text,
      rejection_reason: text,
      user_message_id: { type: 'string', description: 'Optional user message id confirming adoption or rejecting a delivered version.' },
      user_adopted: { type: 'boolean', description: 'Set true only when user explicitly adopted the delivered result (attach user_message_id).' },
      steps: array(mStep),
      step_updates: array(mStep),
      remove_step_ids: { type: 'array', items: text, description: 'Optional stage ids to explicitly remove.' },
      replace_steps: { type: 'boolean', description: 'Set true only when intentionally replacing the entire stage list (default false = upsert by id).' },
      ack_notice_ids: { type: 'array', items: text, description: 'Optional governance notice IDs from pending_governance_notices that you have reviewed and handled.' },
      clear: flag,
    }),
    updateTaskInput,
    updateTaskPlatformArgs],
  ['send_input', 'Send input to a Session or Conversation. Choose kind carefully: "reply" ONLY answers a pending protocol prompt listed in pending_requests (pass request_id when multiple); "steer" intervenes on an active running session (for engines with steer_mode:"queued_or_interrupt" such as agy/acp, normal steer queues until the current turn finishes — pass interrupt:true to immediately abort the current turn and redirect in place); "next" resumes a finished resumable session (can_continue:true). Pass resource_refs:[{kind:"file",id} | {kind:"workspace_file",workspace_id,path}] to attach new images, screenshots, or reference media. Omit target to act on your sole active/resumable session in this room; pass end_turn:true when done dispatching.',
    mObj({ target: mExecRef, kind: oneOf('reply', 'steer', 'next'), input: value, resource_refs: { type: 'array', items: mRef, description: 'Optional new file/workspace_file refs (images, screenshots, media) to attach to this steer/next input.' }, release_message_id: { type: 'string', description: 'Optional user message id that releases a locked stage gate for write-capable next/steer.' }, acknowledge_goal_revision: flag, expected_goal_revision: integer, sample_scope: flag, request_id: text, interrupt: flag, control_version: integer, end_turn: { type: 'boolean', description: 'True to end turn immediately and wait for async receipt (default false).' } }, ['kind', 'input']),
    object({ target: executionRefOrId, kind: oneOf('reply', 'steer', 'next'), input: value, resource_refs: array(ref), release_message_id: eventOrId, acknowledge_goal_revision: flag, expected_goal_revision: integer, goal_revision: integer, stop_epoch: integer, sample_scope: flag, request_id: text, interrupt: flag, control_version: integer, end_turn: flag }, ['kind', 'input'])],
  ['stop_session', 'Interrupt the current in-flight run, turn, or process for the selected scope (omit target for your sole active session in this room).',
    mObj({ target: mExecRef, control_version: integer, scope: oneOf('target', 'target_and_owned_calls') }),
    object({ target: executionRefOrId, control_version: integer, scope: oneOf('target', 'target_and_owned_calls') })],
  ['inspect_visual', 'Inspect one or more images (uploaded Room file attachments, workspace screenshots, or room_pins reference art) using the same primary multimodal model in a clean ephemeral side-channel without injecting raw pixels into your conversation window. Returns high-fidelity visual judgment and permanent handles, and saves notes to the externalized media shelf. Pass targets (1–8 image refs, each {kind:"file", id, label?} or {kind:"workspace_file", workspace_id, path, label?} or string "file:<id>") and any free-form natural language question/criteria/context.',
    mObj({
      targets: {
        type: 'array',
        items: value,
        description: '1–8 image handles to inspect or compare side by side: e.g. [{kind:"file", id:"<file_id>", label:"reference"}, {kind:"workspace_file", workspace_id:"room", path:"artifacts/shot.png", label:"current"}].',
      },
      question: { type: 'string', description: 'Optional free-form natural language inspection question, aesthetic criteria, or comparison focus.' },
      context: { type: 'string', description: 'Optional extra background, constraints, or previously rejected directions.' },
      detail: oneOf('high', 'standard'),
      independent: { type: 'boolean', description: 'Set true to opt out of in-flight identical-request coalescing and force an independent visual inspection call.' },
    }, ['targets']),
    object({
      targets: array(value),
      question: text,
      context: text,
      detail: oneOf('high', 'standard'),
      independent: flag,
    }, ['targets'])],
  ['set_wakeup', 'Create, update, or remove (remove:true) an event subscription or time reminder. For a time reminder in the current Room, pass subscription:"new", event_or_time:{kind:"time", at:"2026-12-02T10:00:00+08:00"} (bot defaults to self and scope defaults to current Room).',
    mObj({ bot: text, subscription: { description: '"new", wakeup id, or {id, revision} to update/remove.' }, event_or_time: mWakeupRule, enabled: flag, remove: flag }),
    object({ bot: refOrId, event_or_time: { anyOf: [...subscriptionRules, object({ kind: oneOf('time'), ...timeFields, interval_ms: interval }, ['kind', 'at'])] }, id: text, revision: integer, enabled: flag, remove: flag }),
    wakeupPlatformArgs],
];
