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

function normalizePromptOption(raw) {
  const option = parseJsonIfString(raw);
  if (!option || typeof option !== 'object' || Array.isArray(option)) return option;
  return option.recommended !== undefined
    ? { ...option, recommended: coerceBoolIfString(option.recommended) }
    : option;
}

function normalizePromptQuestion(raw) {
  const question = parseJsonIfString(raw);
  if (!question || typeof question !== 'object' || Array.isArray(question)) return question;
  const out = { ...question };
  if (out.required !== undefined) out.required = coerceBoolIfString(out.required);
  if (out.allow_custom !== undefined) out.allow_custom = coerceBoolIfString(out.allow_custom);
  if (out.secret !== undefined) out.secret = coerceBoolIfString(out.secret);
  if (out.options !== undefined) {
    const options = parseJsonIfString(out.options);
    out.options = Array.isArray(options) ? options.map(normalizePromptOption) : options;
  }
  return out;
}

function normalizePromptInput(raw) {
  const parsed = parseJsonIfString(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
  const out = { ...parsed };
  if (out.secret_target !== undefined) out.secret_target = parseJsonIfString(out.secret_target);
  if (out.questions !== undefined) {
    const questions = parseJsonIfString(out.questions);
    out.questions = Array.isArray(questions) ? questions.map(normalizePromptQuestion) : questions;
  }
  return out;
}

export function sendPlatformArgs(args) {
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
  if (flat.directed !== undefined) flat.directed = coerceBoolIfString(flat.directed);
  if (flat.compact !== undefined) flat.compact = coerceBoolIfString(flat.compact);
  if (flat.canvas_design !== undefined) flat.canvas_design = coerceBoolIfString(flat.canvas_design);
  if (flat.end_turn !== undefined) flat.end_turn = coerceBoolIfString(flat.end_turn);
  if (flat.surface_to_summon !== undefined) flat.surface_to_summon = coerceBoolIfString(flat.surface_to_summon);
  return flat;
}

export function updateTaskPlatformArgs(args) {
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

export function recordMemoryPlatformArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  const out = { ...args };
  if (out.remove !== undefined) out.remove = coerceBoolIfString(out.remove);
  return out;
}

export function wakeupPlatformArgs({ subscription, ...args }) {
  if (args.event_or_time?.kind === 'recurring_time') args.event_or_time = { ...args.event_or_time, kind: 'time' };
  if (subscription === 'new' || subscription === undefined) return args;
  if (typeof subscription === 'string') return { ...args, id: subscription };
  return { ...args, ...subscription };
}
