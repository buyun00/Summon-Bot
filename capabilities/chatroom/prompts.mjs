import { fail } from '../shared/validation.mjs';
import { identifier } from './message-data.mjs';

const SECRET_TARGET_KINDS = new Set(['hub_login', 'hub_register', 'hub_password', 'env', 'vault', 'model_api_key', 'file_env', 'session_input']);
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function defaultSecretQuestions(targetKind) {
  switch (targetKind) {
    case 'vault':
      return [
        { id: 'value', label: '凭据内容', mode: 'secret', required: true, secret: true, field: 'value', custom_placeholder: '输入密码、Token 或连接凭据' },
      ];
    case 'hub_login':
      return [
        { id: 'username', label: '用户名', mode: 'text', required: true, field: 'username', custom_placeholder: '输入云端中枢用户名' },
        { id: 'password', label: '密码', mode: 'secret', required: true, secret: true, field: 'password', custom_placeholder: '输入登录密码' },
      ];
    case 'hub_register':
      return [
        { id: 'invite_code', label: '邀请码', mode: 'text', required: true, field: 'invite_code', custom_placeholder: '输入中枢邀请码' },
        { id: 'username', label: '用户名', mode: 'text', required: true, field: 'username', custom_placeholder: '设置登录用户名' },
        { id: 'password', label: '密码', mode: 'secret', required: true, secret: true, field: 'password', custom_placeholder: '设置登录密码' },
      ];
    case 'hub_password':
      return [
        { id: 'current_password', label: '当前密码', mode: 'secret', required: true, secret: true, field: 'current_password', custom_placeholder: '输入当前密码' },
        { id: 'new_password', label: '新密码', mode: 'secret', required: true, secret: true, field: 'new_password', custom_placeholder: '输入新密码' },
      ];
    case 'model_api_key':
      return [
        { id: 'api_key', label: 'API Key', mode: 'secret', required: true, secret: true, field: 'api_key', custom_placeholder: '输入模型 API Key' },
      ];
    case 'session_input':
      return [
        { id: 'input', label: '敏感输入', mode: 'secret', required: true, secret: true, field: 'input', custom_placeholder: '输入将直接送达执行会话的凭据' },
      ];
    default:
      return [];
  }
}

function normalizeSecretTarget(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { kind: 'vault', label: '凭据保险箱' };
  }
  const kind = SECRET_TARGET_KINDS.has(raw.kind) ? raw.kind : fail('隐私输入投递目标类型无效');
  const out = { kind };
  const copyStr = (key, max = 240) => {
    if (typeof raw[key] === 'string' && raw[key].trim()) out[key] = raw[key].trim().slice(0, max);
  };
  copyStr('label', 120);
  copyStr('hub_url', 240);
  copyStr('connection_id', 160);
  copyStr('provider', 80);
  copyStr('base_url', 240);
  copyStr('model', 160);
  copyStr('name', 80);
  copyStr('workspace', 500);
  copyStr('path', 240);
  copyStr('session_id', 160);
  copyStr('request_id', 160);
  copyStr('vault_id', 64);
  copyStr('vault_name', 80);
  copyStr('vault_category', 32);
  copyStr('vault_note', 240);
  if (raw.activate === true) out.activate = true;
  if (Number.isSafeInteger(raw.control_version) && raw.control_version >= 0) out.control_version = raw.control_version;
  return out;
}

function normalizeQuestion(item, idx, kind, seenQ) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) fail('选择框问题格式无效');
  const qid = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 80) : `q${idx + 1}`;
  if (seenQ.has(qid)) fail('选择框问题 ID 不能重复');
  seenQ.add(qid);
  const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 300) : '';
  if (!label) fail('选择框问题标题不能为空');
  const fallbackMode = kind === 'secret' ? 'secret' : 'single';
  let mode = ['single', 'multi', 'text', 'secret'].includes(item.mode) ? item.mode : fallbackMode;
  const fieldHint = `${item.field || ''} ${item.env_name || ''} ${item.id || ''} ${label}`;
  const looksSensitiveField = /(?:api[\s_-]?key|secret|token|password|passwd|pwd|auth|cred|cookie|private[\s_-]?key|pem|cert|密钥|密码|令牌|口令)/i.test(fieldHint);
  if (kind === 'secret' && mode === 'text' && looksSensitiveField) {
    mode = 'secret';
  }
  const isSecret = mode === 'secret' || item.secret === true;
  const required = item.required !== false;
  const allow_custom = (mode === 'text' || mode === 'secret') ? false
    : item.allow_custom !== undefined ? Boolean(item.allow_custom)
    : kind !== 'permission';
  const custom_placeholder = typeof item.custom_placeholder === 'string' && item.custom_placeholder.trim()
    ? item.custom_placeholder.trim().slice(0, 160) : undefined;
  const field = typeof item.field === 'string' && item.field.trim() ? item.field.trim().slice(0, 80) : undefined;
  const env_name = typeof item.env_name === 'string' && item.env_name.trim() ? item.env_name.trim().slice(0, 128) : undefined;
  if (env_name && !ENV_KEY_RE.test(env_name)) fail('环境变量名格式无效');
  const default_value = !isSecret && typeof item.default_value === 'string' && item.default_value.trim()
    ? item.default_value.trim().slice(0, 300) : undefined;
  const hint = typeof item.hint === 'string' && item.hint.trim() ? item.hint.trim().slice(0, 240) : undefined;
  let options = [];
  if (mode !== 'text' && mode !== 'secret') {
    if (!Array.isArray(item.options) || !item.options.length || item.options.length > 20) {
      fail('单选或多选问题须包含 1 至 20 个选项');
    }
    const seenOpt = new Set();
    options = item.options.map((opt, optIdx) => {
      if (!opt || typeof opt !== 'object' || Array.isArray(opt)) fail('选项格式无效');
      const oid = typeof opt.id === 'string' && opt.id.trim() ? opt.id.trim().slice(0, 80) : `opt${optIdx + 1}`;
      if (seenOpt.has(oid)) fail('同一问题的选项 ID 不能重复');
      seenOpt.add(oid);
      const optLabel = typeof opt.label === 'string' && opt.label.trim() ? opt.label.trim().slice(0, 160) : '';
      if (!optLabel) fail('选项名称不能为空');
      const description = typeof opt.description === 'string' && opt.description.trim()
        ? opt.description.trim().slice(0, 240) : undefined;
      const tone = ['default', 'primary', 'danger'].includes(opt.tone) ? opt.tone : 'default';
      return {
        id: oid,
        label: optLabel,
        ...(description ? { description } : {}),
        ...(opt.recommended === true ? { recommended: true } : {}),
        ...(tone !== 'default' ? { tone } : {}),
      };
    });
  }
  return {
    id: qid,
    label,
    mode,
    required,
    allow_custom,
    ...(isSecret ? { secret: true } : {}),
    ...(field ? { field } : {}),
    ...(env_name ? { env_name } : {}),
    ...(default_value ? { default_value } : {}),
    ...(hint ? { hint } : {}),
    ...(custom_placeholder ? { custom_placeholder } : {}),
    ...(options.length ? { options } : {}),
  };
}

export function normalizePrompt(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) fail('选择框格式无效');
  const kind = ['question', 'permission', 'confirm', 'secret'].includes(raw.kind) ? raw.kind : 'question';
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 120) : undefined;
  const description = typeof raw.description === 'string' && raw.description.trim() ? raw.description.trim().slice(0, 400) : undefined;
  const submit_label = typeof raw.submit_label === 'string' && raw.submit_label.trim() ? raw.submit_label.trim().slice(0, 40) : undefined;
  const secret_target = kind === 'secret' ? normalizeSecretTarget(raw.secret_target) : undefined;
  const rawQuestions = Array.isArray(raw.questions) && raw.questions.length
    ? raw.questions
    : (kind === 'secret' ? defaultSecretQuestions(secret_target.kind) : []);
  if (!Array.isArray(rawQuestions) || !rawQuestions.length || rawQuestions.length > 12) {
    fail(kind === 'secret' ? '隐私输入窗须包含 1 至 12 个输入项' : '选择框须包含 1 至 12 个问题');
  }
  const seenQ = new Set();
  const questions = rawQuestions.map((item, idx) => normalizeQuestion(item, idx, kind, seenQ));
  return {
    kind,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(submit_label ? { submit_label } : {}),
    ...(secret_target ? { secret_target } : {}),
    questions,
  };
}

function normalizeAnswer(item, byId, seenAnswerIds) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) fail('回答条目格式无效');
  const question_id = identifier(item.question_id, '问题 ID');
  if (seenAnswerIds.has(question_id)) fail('同一问题不能重复作答');
  seenAnswerIds.add(question_id);
  const q = byId.get(question_id);
  if (!q) fail('回答对应的问题 ID 不存在');
  const isSecretField = q.mode === 'secret' || q.secret === true;
  const optMap = new Map((q.options || []).map(o => [o.id, o.label]));
  if (item.selected_ids !== undefined && !Array.isArray(item.selected_ids)) {
    fail('选项列表格式无效');
  }
  const rawSelected = Array.isArray(item.selected_ids) ? item.selected_ids : [];
  const selected_ids = [];
  const seenSelected = new Set();
  for (const v of rawSelected) {
    if (typeof v !== 'string' || !optMap.has(v)) {
      fail('回答包含不属于该问题的无效选项');
    }
    if (!seenSelected.has(v)) {
      seenSelected.add(v);
      selected_ids.push(v);
    }
  }
  const selected_labels = selected_ids.map(oid => optMap.get(oid));
  // Never persist raw values of secret fields in chat history or Bot context.
  const custom_text = isSecretField
    ? ''
    : (typeof item.custom_text === 'string' ? item.custom_text.trim().slice(0, 4000) : '');
  if (custom_text && q.mode !== 'text' && q.allow_custom === false) {
    fail('该问题不支持自定义输入');
  }
  if (q.mode === 'single' && selected_ids.length > 1) fail('单选题只能选择一个选项');
  if (q.required !== false && !isSecretField && !selected_ids.length && !custom_text) {
    fail('必答问题请至少选择一项或填写内容');
  }
  return {
    question_id,
    label: q.label,
    selected_ids,
    selected_labels,
    ...(isSecretField ? { redacted: true } : {}),
    ...(custom_text ? { custom_text } : {}),
  };
}

export function normalizePromptResponse(raw, room, lookupMessage) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) fail('选择框答复格式无效');
  const prompt_message_id = identifier(raw.prompt_message_id, '选择框消息 ID');
  const promptMsg = lookupMessage(prompt_message_id);
  if (!promptMsg || promptMsg.roomId !== room.id || !promptMsg.prompt) {
    fail('目标选择框不存在或不属于当前会话', 404);
  }
  const skipped = raw.skipped === true;
  if (skipped) {
    return {
      promptMsg,
      value: { prompt_message_id, skipped: true, answers: [] },
    };
  }
  if (!Array.isArray(raw.answers) || !raw.answers.length || raw.answers.length > 12) {
    fail('请至少填写一项选择结果');
  }
  const isSecretPrompt = promptMsg.prompt.kind === 'secret';
  const byId = new Map(promptMsg.prompt.questions.map(q => [q.id, q]));
  const seenAnswerIds = new Set();
  const answers = raw.answers.map(item => normalizeAnswer(item, byId, seenAnswerIds));
  if (!isSecretPrompt) {
    for (const q of promptMsg.prompt.questions) {
      if (q.required !== false && !seenAnswerIds.has(q.id)) {
        fail(`请先完成必答问题：${q.label}`);
      }
    }
  }
  let secret_delivery;
  if (isSecretPrompt && raw.secret_delivery && typeof raw.secret_delivery === 'object' && !Array.isArray(raw.secret_delivery)) {
    const d = raw.secret_delivery;
    secret_delivery = {
      ...(typeof d.target_kind === 'string' && d.target_kind.trim() ? { target_kind: d.target_kind.trim().slice(0, 60) } : {}),
      ...(typeof d.target_label === 'string' && d.target_label.trim() ? { target_label: d.target_label.trim().slice(0, 160) } : {}),
      ...(Array.isArray(d.configured_keys) ? { configured_keys: d.configured_keys.filter(k => typeof k === 'string' && k.trim()).slice(0, 20).map(k => k.trim().slice(0, 128)) } : {}),
      ...(typeof d.detail === 'string' && d.detail.trim() ? { detail: d.detail.trim().slice(0, 240) } : {}),
    };
  }
  return {
    promptMsg,
    value: {
      prompt_message_id,
      answers,
      ...(secret_delivery && Object.keys(secret_delivery).length ? { secret_delivery } : {}),
    },
  };
}
