import assert from 'node:assert/strict';
import test from 'node:test';
import { TaskManager, taskRecords } from '../../capabilities/platform/tasks.mjs';
import { RecordStore } from '../../capabilities/shared/store.mjs';

const now = Date.parse('2026-01-01T12:00:00Z');
const start = now - 300_000;
const created_at = new Date(start).toISOString();
const room = { id: 'r', members: ['user', 'b'] };
const goal = { id: 'g', title: '交付', status: 'active', created_at };
const working = { ...goal, liveness: { state: 'working' } };
const next = { ...goal, id: 'n', title: '下一项' };
const session = { execution_ref: { kind: 'session', id: 's' }, bot_id: 'b', created_at, status: 'running' };
const activity = { phase: 'thinking', bot_id: 'b', text: '准备', started_at: created_at };
const prompt = { title: '请 **确认** [方案](draft)' };
const idle = { visible: false, tone: 'idle', live: false, title: '', progress: '', detail: '', started_at: null, silent_ms: 0, rail_pct: null };
const warn = { ...idle, visible: true, tone: 'warn', title: goal.title };
const live = { ...warn, tone: 'ok', live: true, started_at: start };

function managerFor(t, silence) {
  t.mock.timers.enable({ apis: ['Date'], now });
  const store = new RecordStore(':memory:');
  t.after(() => store.close());
  return new TaskManager({
    store,
    names: { b: '小白', a: '小安', user: '本人' },
    actorLabel(id) { return this.names[id]; },
    exec: { silence, liveSilenceInfo(id) { return this.silence?.[id]; } },
  });
}

// Compare complete wire objects through the existing TaskManager entry point.
function check(name, { tasks = [], executions = [], activities = [], prompts, silentMs }, expected) {
  test(name, t => {
    const manager = managerFor(t, silentMs == null ? null : { s: { silentMs } });
    assert.deepEqual(manager.deriveWorkSummary(room, tasks, executions, activities, prompts), expected);
  });
}

check('cancelled goals, conversations and fast reads stay invisible', {
  tasks: [null, { status: 'cancelled', gate: { locked: true } }],
  executions: [{ execution_ref: { kind: 'conversation' } }], activities: [{ phase: 'fast_read' }],
}, idle);
check('missing activity and execution lists are treated as empty', { executions: null, activities: null }, idle);
check('non-text task title and waiting reason are not rendered', {
  tasks: [{ ...goal, status: 'waiting', title: 42, waiting_reason: {} }],
}, { ...warn, title: '', detail: '' });
check('locked milestone wins over an open prompt and ongoing work', {
  tasks: [working, { ...next, gate: { locked: true, total: 3, current: 7, reason: '## 审批' } }],
  prompts: [prompt], executions: [session],
}, { ...warn, title: next.title, progress: '3/3', rail_pct: 100, detail: '审批' });
check('locked milestone uses the minimum rail and fallback reason', {
  tasks: [{ ...goal, gate: { locked: true, total: 4 } }],
}, { ...warn, progress: '0/4', rail_pct: 6, detail: '已完成当前阶段，等你确认' });
check('waiting reason fills in a missing milestone reason', {
  tasks: [{ ...goal, gate: { locked: true }, waiting_reason: '等待决定' }],
}, { ...warn, detail: '等待决定' });
check('standalone prompt uses the first sender and preview', {
  prompts: [{ sender_name: '  小白  ', preview: '确认\n发出' }, prompt],
}, { ...warn, title: '小白', detail: '确认 发出' });
check('prompt has safe defaults even without a sender', { prompts: [{}] },
  { ...warn, title: '等你确认', detail: '等你确认' });
check('a prompt pauses a live goal while preserving stage progress', {
  tasks: [{ ...working, progress: { total: 4, done: 1, current_step_index: 3, current_step_status: 'in_progress' } }],
  prompts: [prompt], activities: [activity],
}, { ...warn, progress: '阶段 3/4', rail_pct: 36, detail: '请 确认 方案' });
check('a prompt hides individual progress with multiple active goals', {
  tasks: [{ ...goal, progress: { total: 4 } }, next], prompts: [prompt],
}, { ...warn, title: '2 条主线进行中', detail: '请 确认 方案' });

check('solo activity can drive the summary without a session', { activities: [activity] },
  { ...live, title: '小白', detail: '准备' });
check('invalid activity time falls back to now and missing bot has a neutral label', {
  activities: [{ started_at: 'invalid' }],
}, { ...live, title: '执行中', detail: '处理中', started_at: now });
check('missing activity time retains the original Date.parse(0) value', {
  activities: [{ text: '准备' }],
}, { ...live, title: '执行中', detail: '准备', started_at: Date.parse(0) });
check('heavy session takes precedence over a lightweight session and the activity', {
  executions: [session, { ...session, is_heavy: true, execution_actor: { id: 'a' }, work_summary: '生成中' }],
  activities: [activity], silentMs: 240_001,
}, { ...live, title: '小安', detail: '生成中', silent_ms: 240_000 });
check('multiple live sessions count only displayed sessions', {
  executions: [{ ...session, live_progress: '运行' }, session], silentMs: 119_999,
}, { ...live, title: '2 项进行中', detail: '运行', silent_ms: 60_000 });
check('exactly two minutes of silence changes a solo session to a warning', {
  executions: [{ ...session, bot_id: 'unknown' }], silentMs: 120_000,
}, { ...warn, title: 'unknown', detail: '2 分钟没动静', silent_ms: 120_000 });
check('waiting for input wins over a quiet session', {
  executions: [{ ...session, status: 'needs_input', waiting_reason: '## 提供选项' }], silentMs: 185_221,
}, { ...warn, title: '小白', detail: '提供选项', silent_ms: 180_000 });
check('waiting without instructions uses the generic label', {
  executions: [{ ...session, status: 'awaiting_input' }],
}, { ...warn, title: '小白', detail: '等待处理' });

const observed = {
  ...goal, live_summary: '整体进展', live_summary_scope: 'task', live_summary_updated_at: created_at,
  liveness: { state: 'working', latest_session_started_ms: start, active_bot_id: 'a', activity_text: '执行检查' },
};
check('observer refresh exactly at latest session start takes precedence over one actor', {
  tasks: [observed], executions: [{ ...session, work_summary: '单项' }],
}, { ...live, detail: '整体进展' });
check('stale observer text never takes ownership of another actor’s work', {
  tasks: [{ ...observed, live_summary_updated_at: new Date(start - 1).toISOString() }], executions: [session],
}, { ...live, detail: '小安 · 执行检查' });
check('invalid observer timestamp cannot displace newer activity', {
  tasks: [{ ...observed, live_summary_updated_at: 'invalid' }],
}, { ...live, detail: '小安 · 执行检查' });
check('two heavy sessions preserve task synthesis even if a new session started', {
  tasks: [{ ...observed, live_summary_scope: 'session', liveness: {
    ...observed.liveness, live_sessions: [{ is_heavy: true }, { is_heavy: true }],
  } }],
}, { ...live, detail: '整体进展' });
check('parallel goals use the working task and hide its progress', {
  tasks: [goal, { ...working, id: 'g2', liveness: { ...observed.liveness, activity_text: '小安已开始' }, progress: { total: 3 } }],
}, { ...live, title: '2 条主线并行', detail: '小安已开始' });
check('user activity stays unprefixed and uses the linked session start', {
  tasks: [{ ...goal, liveness: { ...observed.liveness, active_bot_id: 'user', live_sessions: [{ started_at: new Date(now).toISOString() }] } }],
}, { ...live, detail: '执行检查', started_at: now });
check('available execution beats stale observer text and starts the timer', {
  tasks: [{ ...goal, live_summary: '旧进展' }], silentMs: 119_999,
  executions: [{ ...session, status: 'needs_input' }, { ...session, execution_actor: { id: 'a' }, created_at: new Date(now).toISOString(), live_progress: '检查' }],
}, { ...live, detail: '小安 · 检查', started_at: now });
check('session without actor or progress stays anonymous', {
  tasks: [goal], executions: [{ ...session, bot_id: null }],
}, { ...live, detail: '运行中' });
check('task synthesis fills in when only generic activity remains', {
  tasks: [{ ...goal, live_summary: '已有摘要' }], activities: [activity],
}, { ...live, detail: '已有摘要' });
check('substantive activity keeps a task live despite a quiet execution', {
  tasks: [goal], executions: [session], activities: [activity], silentMs: 120_000,
}, { ...live, detail: '小白 · 准备' });
check('anonymous activity without text uses the generic label', {
  tasks: [goal], activities: [{}],
}, { ...live, detail: '处理中' });
check('live room activity can use a waiting task when no active goal exists', {
  tasks: [{ ...goal, status: 'waiting', created_at: null }], activities: [activity],
}, { ...live, detail: '小白 · 准备', started_at: Date.parse(0) });
check('work without sessions uses the current step and caps an incomplete rail', {
  tasks: [{ ...working, progress: { total: 2, done: 2, current_step_title: '**收尾**' } }],
}, { ...live, detail: '收尾', progress: '阶段 2/2', rail_pct: 96 });
check('invalid task timestamp leaves the timer unset', { tasks: [{ ...working, created_at: 'invalid' }] },
  { ...live, detail: '推进中', started_at: null });
check('completed goals fill the rail', { tasks: [{ ...goal, status: 'completed', progress: { total: 3 } }] },
  { ...warn, tone: 'ok', progress: '3/3 阶段', rail_pct: 100, detail: '已完成' });
check('completed goal without stages still fills the rail', { tasks: [{ ...goal, status: 'completed' }] },
  { ...warn, tone: 'ok', rail_pct: 100, detail: '已完成' });
check('waiting task keeps the full title and minimum rail and formats its detail preview', {
  tasks: [{ ...goal, status: 'waiting', title: '题'.repeat(61), waiting_reason: '**等** '.repeat(50), progress: { total: 2 } }],
}, { ...warn, title: '题'.repeat(61), detail: '等 '.repeat(45), progress: '阶段 1/2', rail_pct: 8 });
check('waiting task without a reason', { tasks: [{ ...goal, status: 'waiting' }] }, { ...warn, detail: '等待中' });
check('quiet task defaults to two minutes even with an input-only session', {
  tasks: [goal], executions: [{ ...session, status: 'awaiting_input' }],
}, { ...warn, detail: '2 分钟没动静', silent_ms: 120_000 });
check('idle parallel goals hide individual progress during audit', {
  tasks: [{ ...goal, liveness: { silent_ms: 3_719_999 }, audit_count: 1, gate: { total: 4 } }, next],
}, { ...warn, title: goal.title, detail: '1 小时 1 分没动静 · 核实中', silent_ms: 3_660_000 });
check('exact hours omit the minute component', { tasks: [{ ...goal, liveness: { silent_ms: 3_600_000 } }] },
  { ...warn, detail: '1 小时没动静', silent_ms: 3_600_000 });

test('the manager does not consult session state behind a locked gate or swallow lookup errors', t => {
  const manager = managerFor(t);
  const failure = new Error('lookup failed');
  manager.platform.exec.liveSilenceInfo = () => { throw failure; };
  const summary = manager.deriveWorkSummary(room, [{ ...goal, gate: { locked: true } }], [session], []);
  assert.equal(summary.tone, 'warn');
  assert.throws(() => manager.deriveWorkSummary(room, [goal], [session], []), error => error === failure);
});

test('buildWorkState projects the same summary from real room records and hides archived rooms', t => {
  const manager = managerFor(t);
  const { store } = manager.platform;
  const read = () => manager.buildWorkState(room.id, undefined, { activeSessions: [], activities: [] }).summary;
  assert.deepEqual(read(), idle);
  store.save('rooms', room);
  store.save(taskRecords, { ...goal, room_id: room.id, goal_revision: 1, steps: [] });
  assert.deepEqual(read(), { ...warn, detail: '5 分钟没动静', silent_ms: 300_000 });
  manager.platform.room = { listOpenPrompts: () => [prompt] };
  assert.deepEqual(read(), { ...warn, detail: '请 确认 方案' });
  store.save('rooms', { id: room.id, archivedAt: created_at });
  assert.deepEqual(read(), idle);
});
