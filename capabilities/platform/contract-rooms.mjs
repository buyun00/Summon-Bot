import { roleIds } from '../bot-management/roles.mjs';
import { sendPlatformArgs } from './contract-arguments.mjs';
import {
  array, eventOrId, flag, integer, kinds, mObj, mRef, nullableText, object, oneOf,
  principal, readRef, ref, refOrId, roomOrId, text, typedRef,
} from './contract-schema.mjs';

// Build independent prompt trees for the model and runtime from the same field order.
function promptSchema(makeObject) {
  const secretTarget = makeObject({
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
  const promptOption = makeObject({
    id: text,
    label: text,
    description: text,
    recommended: flag,
    tone: oneOf('default', 'primary', 'danger'),
  }, ['id', 'label']);
  const promptQuestion = makeObject({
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
  return makeObject({
    kind: oneOf('question', 'permission', 'confirm', 'secret'),
    title: text,
    description: text,
    submit_label: text,
    secret_target: secretTarget,
    questions: array(promptQuestion),
  });
}

const references = array(ref);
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
const sendWorkspaceAttachment = object({
  source: object({ kind: oneOf('workspace'), id: text }, ['kind', 'id']),
  path: text,
  name: text,
}, ['source', 'path']);
const sendAttachmentItem = { anyOf: [refOrId, sendWorkspaceAttachment] };
const delegatedByValue = {
  anyOf: [
    text,
    object({ kind: text, id: text, label: text, scope: text }),
  ],
};
const roomMessageFields = {
  text,
  details: text,
  attachments: array(sendAttachmentItem),
  references,
  mentions: array(principal),
  reply_to: eventOrId,
  for_session_id: text,
  task_id: text,
  delivery_result_id: text,
  delivery_result_revision: integer,
  origin_message_id: eventOrId,
  presentation: oneOf('bubble', 'article'),
  supersedes: eventOrId,
  correction_note: text,
  directed: flag,
  compact: flag,
  canvas_design: flag,
  delegated_by: delegatedByValue,
  delegatedBy: delegatedByValue,
  awaiting_reply: flag,
  urgent: flag,
  severity: text,
  surface_to_summon: { anyOf: [flag, text] },
  end_turn: flag,
  prompt: promptSchema(object),
  prompt_response: messagePromptResponse,
  close_prompts: array(closePromptItem),
};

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

const mReadRef = mObj({ kind: text, id: text }, ['kind']);
const mSendMessage = mObj({
  to: { type: 'string', description: 'Optional target Room id/name (omit to send to current Room).' },
  text: { type: 'string', description: 'User-facing plain text (keep progress brief; lead with conclusions & user impact; explain trade-offs or disagreements clearly when they matter). Server-enforced REQUIRED (non-empty) whenever attaching prompt or setting awaiting_reply:true — never leave text blank or hide the decision/question inside collapsed details.' },
  details: { type: 'string', description: 'Technical details / peer handoff (COLLAPSED by default in UI; NEVER put questions or decision lists awaiting the user inside details). Omit text for silent peer-only handoffs.' },
  attachments: {
    type: 'array',
    description: 'File IDs or direct Workspace file sources ({source:{kind:"workspace",id:"room"|wsId}, path:"artifacts/demo.mp4", name?}) — workspace files are registered into the Room and sent atomically in this single send call without a separate save_file roundtrip.',
    items: {
      anyOf: [
        text,
        mObj({
          source: mObj({ kind: text, id: text }, ['kind', 'id']),
          kind: text,
          workspace_id: text,
          workspace: text,
          path: text,
          name: text,
        }),
      ],
    },
  },
  references: array(mRef),
  mentions: array(text),
  reply_to: { type: 'string', description: 'Message #seq (e.g. "#8550") or id.' },
  task_id: { type: 'string', description: 'Optional 8-char task id (auto-bound when room has one active task).' },
  delivery_result_id: { type: 'string', description: 'Optional exact registered result_id (e.g. from receipt delivery_version.result_id) when formally delivering that artifact version to the user.' },
  delivery_result_revision: { type: 'integer', description: 'Optional exact result_revision matching delivery_result_id when formally delivering that specific artifact version.' },
  presentation: { enum: ['bubble', 'article'], description: 'Optional: "article" for structured analysis, proposals, or tables (wide borderless reading layout); "bubble" for brief chat.' },
  supersedes: { type: 'string', description: 'Optional: earlier message #seq or id in this Room that this message corrects or supersedes.' },
  correction_note: { type: 'string', description: 'Optional: concise 1-sentence correction summary shown on the superseded message when supersedes is set.' },
  directed: { type: 'boolean', description: 'Optional: when true with mentions, wake only the mentioned Bots without broadcasting to other room_base members.' },
  compact: { type: 'boolean', description: 'Optional: collapse routine canvas/UI operation notes into a compact one-line UI item (NEVER call send with compact:true just to say "staying silent"; if you have nothing to say, simply end your turn without calling send).' },
  awaiting_reply: { type: 'boolean', description: 'Set true ONLY on genuine open-ended questions where you actually need the user’s reply to proceed (never on polite closings like "anything else?").' },
  urgent: { type: 'boolean', description: 'Optional: mark this update/alert as urgent so Summon surface notifications treat it with urgent priority.' },
  severity: { type: 'string', description: 'Optional structured severity level (e.g. info | warning | error | critical | urgent).' },
  surface_to_summon: { anyOf: [flag, text], description: 'Optional (non-Summon rooms): set true or a concise 1-sentence summary when a notification update (external event/alert, completed long job) should surface as a calm bubble in the main Summon room while the user is away. Blocking prompts/awaiting_reply surface automatically as live bubbles; set false to explicitly suppress.' },
  close_prompts: { type: 'array', items: { description: 'Message id/#seq or {message_id, reason?} of earlier open prompts in this room that have now been answered in prose or superseded.' }, description: 'Optional list of earlier open prompt message ids in this room to close cleanly as resolved/superseded.' },
  end_turn: { type: 'boolean', description: 'True to end turn after sending this non-empty message (never send an empty message for end_turn; default false).' },
  prompt: { ...promptSchema(mObj), description: 'Structured user prompt (confirm/permission/question/secret). Exhaust local scripts, sibling tools/MCP, summon_find({kind:"vault"|"capability"}), scan_local_history/memory, and main-chat native tools BEFORE prompting the user for credentials, entries, or manual actions; state what was checked in 1 sentence.' },
});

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
    purposes: object({ fast_read: purposeModelOverride, task_observer: purposeModelOverride, room_dream: purposeModelOverride, conversation: purposeModelOverride, pi_session: purposeModelOverride, reflection: purposeModelOverride }),
  }, ['mode', 'connection_id']),
  object({
    connection_id: text,
    id: text,
    thinking_level: nullableText,
    purposes: object({ fast_read: purposeModelOverride, task_observer: purposeModelOverride, room_dream: purposeModelOverride, conversation: purposeModelOverride, pi_session: purposeModelOverride, reflection: purposeModelOverride }),
  }, ['connection_id']),
  { type: 'null' },
] };

const mModel = mObj({
  mode: oneOf('follow_default', 'follow_connection', 'custom'),
  connection_id: text,
  id: text,
  thinking_level: text,
  purposes: { type: 'object', description: 'Optional per-purpose overrides: fast_read, task_observer, conversation, pi_session.' },
});

export const roomTools = [
  ['find', 'Find accessible objects across rooms and sources. Omit `kind` when providing `query` to run unified cross-room search across authorized business materials (messages, files, knowledge, room playbooks, work_cases, claims/counterexamples, open_questions, visual notes, authorized receipts) — results include origin, revision, use:"reference", coverage, and ready-to-use read_args. Pass explicit `kind` (bot, room, event, file, session, wakeup, conversation, call, wait, workspace, engine, capability, knowledge, vault, tension, idea) and optional `scope` for targeted lookup. Passing query with kind:"capability" performs unified goal-driven discovery across tools, CLIs, MCPs, skills, and playbooks.',
    mObj({ kind: oneOf(...kinds), scope: mRef, query: text, cursor: text }),
    object({ kind: oneOf(...kinds), scope: ref, query: text, cursor: text })],
  ['read', 'Read an object, history/output (session defaults to latest tail without cursor; pass `lines` for tail line count or `limit` for bytes/items), file/attachment (supports viewing images directly), workspace file/dir (supports viewing PNG/JPEG/WebP/GIF images directly; put path/directory at top level, not inside ref), knowledge, capability, Bot folder, Room playbook ({kind:"room",id?}, path:"playbook.md"), host profile/experience ({kind:"user",id:"user"}, path:"host-profile.md"|"host-experience.md"), work_case/claim/open_question reference records, point-in-time read-only task snapshot ({kind:"task",id}), or engine file. Supports 8-char short ids and #seq.',
    mObj({ ref: mReadRef, path: text, directory: text, revision: { type: 'integer', minimum: 1 }, cursor: text, limit: { type: 'integer', minimum: 1, maximum: 262144 }, lines: { type: 'integer', minimum: 1, maximum: 5000 } }, ['ref']),
    object({ ref: readRef, path: text, directory: text, revision: { type: 'integer', minimum: 1 }, cursor: text, limit: { type: 'integer', minimum: 1, maximum: 262144 }, lines: { type: 'integer', minimum: 1, maximum: 5000 } }, ['ref'])],
  ['send', 'Publish a non-empty Room message (`message:{text?,details?,...}`). Omit `to` to send to current Room. Put user-facing conclusions, key trade-offs, and disagreements directly in `text` (keep routine progress crisp); `details` is COLLAPSED by default for technical/peer handoffs (omit `text` for silent peer handoffs; NEVER hide user decisions/questions inside `details`). Before sending `prompt` (`secret`/`confirm`/`permission`) or asking the user for credentials/entries/manual steps, exhaust local tools, vault/capability lookup, local history/memory, and main-chat native tools first, and state what was checked concisely. When genuinely waiting on the user to confirm/choose/approve, attach `prompt` (`confirm`/`permission`/`question`/`secret`) WITH non-empty `text`; for genuine blocking open-text questions set `awaiting_reply:true` WITH non-empty `text` (never on polite closing remarks). Use `close_prompts` when earlier open prompts in this Room are already answered in prose or superseded. In non-Summon rooms, pass `surface_to_summon:true` (or a concise summary) for milestone deliveries, external event reports, or alerts while the user is away (pass `false` to suppress; blocking prompts/awaiting_reply surface automatically as live bubbles). Set `end_turn:true` when done with tools this turn.',
    mObj({ message: mSendMessage }, ['message']),
    object({ to: roomOrId, ...roomMessageFields }),
    sendPlatformArgs],
  ['save_file', 'Save UTF-8 text or copy a File/Workspace source into a Room, Workspace, knowledge ({kind:"knowledge",id:"shared"}), Bot/capability/engine folder, or host profile ({kind:"user",id:"user"}, path:"host-profile.md", Summon/lead only). Use record_memory (not save_file) for project playbooks and host-experience.md. Never write secrets.',
    mObj({
      space: mRef,
      path: text,
      content_or_source: { description: 'UTF-8 string, {text}, {source:{kind:"file",id}}, or {source:{kind:"workspace",id},path} (direct copy works into both Room and Workspace targets).' },
      revision: integer,
      sources: array(mRef),
      sample_scope: flag,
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
      sample_scope: flag,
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
  ['create_room', 'Create a Room with members, optional title, attached_workspaces (external host code/project directories; every Room also gets its own automatic default Room workspace for Summon docs/refs/artifacts), lead_bot, origin_room (auto-defaults to current Room when called from a Room), initiative_policy, room_presentation, and opening_message. When called from a Room with opening_message, the platform automatically delivers the kickoff to the new Room’s mentioned members or Summon lead so work runs inside the new Room — do NOT also open or continue work sessions for that new Room in the origin Room. If you are inside a lightweight Focus room and the user wants to turn this ongoing topic into a formal group, call promote_focus to upgrade the current room in-place instead of calling create_room to spawn a duplicate group.',
    mObj({
      members: array(text),
      title: text,
      mode: oneOf('group', 'direct'),
      attached_workspaces: array(text),
      lead_bot: text,
      origin_room: text,
      initiative_policy: oneOf('important_only', 'ambient', 'off'),
      room_presentation: oneOf('work', 'companion'),
      opening_message: { description: 'Opening kickoff text string, or {text, mentions?, references?, attachments?}. Include the full goal/clues here so the new Room executes directly; mention a specific specialist if already added, or omit mentions to wake the new Room’s Summon lead.' },
      skip_welcome: flag,
      auto_title: flag,
    }, ['members']),
    object({
      members: array(principal),
      title: text,
      mode: oneOf('group', 'direct'),
      attached_workspaces: array(refOrId),
      lead_bot: { anyOf: [typedRef('bot'), text] },
      origin_room: roomOrId,
      initiative_policy: oneOf('important_only', 'ambient', 'off'),
      room_presentation: oneOf('work', 'companion'),
      opening_message: createRoomOpeningMessage,
      skip_welcome: flag,
      auto_title: flag,
    }, ['members'])],
  ['configure_room', 'Update Room title, membership, pins, initiative_policy, room_presentation, or attached_workspaces (external host code/project directories; the Room’s own default workspace is always present) at its current revision (omit room for current Room).',
    mObj({ room: text, revision: integer, title: text, attached_workspaces: array(text), initiative_policy: oneOf('important_only', 'ambient', 'off'), room_presentation: oneOf('work', 'companion'), add_members: array(text), remove_members: array(text), pin_add: array(mRef), pin_remove: array(mRef) }, ['revision']),
    object({ room: refOrId, revision: integer, title: text, attached_workspaces: { anyOf: [array(refOrId), { type: 'null' }] }, initiative_policy: oneOf('important_only', 'ambient', 'off'), room_presentation: oneOf('work', 'companion'), add_members: array(principal), remove_members: array(principal), pin_add: array(ref), pin_remove: array(ref) }, ['revision'])],
  ['detach_to_focus', 'Summon Hub lead only: smoothly detach any ongoing multi-turn topic (whether casual life planning such as weekend outings, travel, shopping, or deeper discussion) or quick multi-step task from the Summon Hub into a lightweight Focus item (dropdown under Summon, max 5) so it continues cleanly without Hub noise. Keep only true one-shot standalone lookups in the Hub; once the user follows up around the same thread, detach it proactively—Focus items auto-shelve effortlessly after cooling down. If the topic is anchored to an upcoming date/time window (e.g. a weekend outing, trip, meeting, or deadline), pass optional resurface_at (ISO-8601 with local offset) and resurface_reason so the Attention Tension wakes you naturally at that window to share timely live context (weather, status, prep) and resurface the Focus organically. Pass a concise title, the exact carry_message_ids (#seq or event id) belonging strictly to this topic (NEVER carry unrelated notifications or other Q&A), and an optional opening_note so your Focus clone immediately answers the latest turn or continues work. After calling detach_to_focus, do NOT reply or open sessions in the Hub — the Hub automatically shows a quiet signpost pill and your Focus clone takes over immediately.',
    mObj({
      title: { type: 'string', description: 'Concise topic title (e.g. "家用 NAS 选型对比", "12 月发票整理").' },
      carry_message_ids: { type: 'array', items: text, description: 'Exact message IDs or #seq from the Summon Hub belonging strictly to this topic (user & Bot messages to migrate in order).' },
      opening_note: { type: 'string', description: 'Optional concise goal/constraints handoff for the new Focus clone to continue immediately without showing an extra chat bubble.' },
      initial_half_life_hours: { type: 'number', description: 'Optional decay half-life in hours (default 24).' },
      resurface_at: { type: 'string', description: 'Optional ISO-8601 datetime with timezone (e.g. "2026-12-25T19:00:00+08:00") when this topic should naturally re-activate with a timely check-in if it cooled during the interim.' },
      resurface_reason: { type: 'string', description: 'Optional brief note explaining what live context to check when resurface_at arrives (e.g. "周末南山梅园出游临近，确认天气与花况").' },
    }, ['title', 'carry_message_ids']),
    object({
      title: text,
      carry_message_ids: array(eventOrId),
      opening_note: text,
      initial_half_life_hours: { type: 'number', minimum: 1, maximum: 720 },
      resurface_at: text,
      resurface_reason: text,
    }, ['title', 'carry_message_ids'])],
  ['promote_focus', 'Focus room lead only: promote the current lightweight Focus room in-place into a formal Project Group (preserving full message history, room workspace, and files, and moving it out of Summon’s Focus dropdown into the main Groups list with zero duplicate rooms). Use this whenever the user asks to turn this ongoing Focus topic into a formal group, OR when a Focus topic transitions under explicit user execution authorization into a substantive multi-stage project build (e.g., creating/attaching an external project workspace, launching a formal execute task with multi-stream production, or requiring specialist teammates). Optionally update title, add specialist members (add_members), attach external host project directories (attached_workspaces), or set shelf_policy ("auto" | "pinned") in one atomic step (omit room for current Focus room).',
    mObj({
      room: text,
      revision: integer,
      title: text,
      add_members: array(text),
      attached_workspaces: array(text),
      shelf_policy: oneOf('auto', 'pinned'),
    }),
    object({
      room: refOrId,
      revision: integer,
      title: text,
      add_members: array(principal),
      attached_workspaces: { anyOf: [array(refOrId), { type: 'null' }] },
      shelf_policy: oneOf('auto', 'pinned'),
    })],
];
