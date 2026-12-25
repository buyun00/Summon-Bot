import assert from 'node:assert/strict';
import test from 'node:test';
import { page } from './web-page.mjs';

const execution = (id, fields = {}) => ({
  execution_ref: { kind: 'session', id }, bot_id: 'bot', status: 'running', work_summary: id, ...fields,
});
const goal = { id: 'g', title: '交付', status: 'active' };
const stages = [
  { title: '草稿', status: 'done' }, { title: '复核', status: 'in_progress', gate_hint: '<确认>' },
  { title: '上线', status: 'pending', gate_hint: '待授权' },
];
const hubId = 'room-default-summon';

async function drawer() {
  const { ui, context, room } = await page();
  ui.openRoomExecution = room.id;
  ui.workMenuOpen = true;
  const render = (work, items = []) => {
    room.work_state = work;
    return context.renderRoomExecutionDrawer(room, items);
  };
  return { ui, render };
}

test('drawer hides empty and closed work and falls back to bot activity only without sessions or goals', async () => {
  const { render, ui } = await drawer();
  const items = [{ name: 'A & B', text: '<准备>' }, { name: 'B' }];
  assert.equal(render({}), '');
  const html = render({ live_executions: [execution('finished', { status: 'completed' })] }, items);
  assert.match(html, /A &amp; B/);
  assert.match(html, /&lt;准备&gt;/);
  assert.match(html, /处理中/);
  assert.equal(html.match(/data-action="stop-room"/g).length, 1);
  ui.openRoomExecution = null;
  assert.equal(render({ tasks: [goal] }, items), '');
});

test('drawer binds linked and explicit sessions once, preferring heavy work and preserving loose sessions', async () => {
  const { render } = await drawer();
  const tasks = [{ ...goal, session_ids: ['linked'] }, { ...goal, id: 'next', title: '下一项' }];
  const html = render({ tasks, live_executions: [
    execution('short', { task_id: goal.id, is_heavy: false }),
    execution('linked', { work_summary: '<进度>', live_progress: 'raw', created_at: '2026-01-01' }),
    execution('small', { is_heavy: false }), execution('loose', { status: 'needs_input', pending_requests: [{ question: '继续吗' }] }),
    execution('second', { task_id: 'next', is_heavy: false, silent_ms: 120_000 }),
  ] }, [{ name: 'fallback' }]);
  assert.doesNotMatch(html, /data-id="(?:short|small)"|fallback|>raw</);
  assert.match(html, /&lt;进度&gt;/);
  assert.match(html, /work-loose-list has-sep[\s\S]*继续吗/);
  assert.equal(html.match(/data-live-timer/g).length, 1);
  assert.equal(html.match(/data-action="cancel-room-task"/g).length, 2);
  assert.equal(html.match(/data-action="stop-room"/g).length, 1);
  assert.equal(html.match(/data-id="linked"/g).length, 1);
  assert.match(html, /data-id="second"[\s\S]*work-live-text is-warn/);
});

test('roadmap keeps active, future, skipped and completed stages ordered, with a versioned gate ahead of resume', async () => {
  const { render, ui } = await drawer();
  const locked = { ...goal, steps: stages, revision: 8, goal_revision: 3, gate: { locked: true, gate_id: 'stage&2', total: 5, current: 6 } };
  const work = { tasks: [locked, { ...goal, id: 'stale', stalled: true }], open_prompts: [{ message_id: 'p', preview: '<答复>' }] };
  const html = render(work);
  assert.match(html, /jump-open-prompt[\s\S]*&lt;答复&gt;[\s\S]*复核[\s\S]*&lt;确认&gt;[\s\S]*上线[\s\S]*待授权[\s\S]*草稿/);
  assert.match(html, /work-goal-prog">5\/5/);
  assert.match(html, /已完成当前阶段，等你确认/);
  assert.match(html, /data-action="approve-room-gate" data-task-id="g" data-gate-id="stage&amp;2" data-goal-revision="3" data-task-revision="8"/);
  assert.doesNotMatch(html, /resume-room-task/);
  locked.steps = [{ title: '跳过', status: 'skipped' }, { title: '初稿', status: 'done' }, ...stages];
  const withSkipped = render(work);
  assert.match(withSkipped, /跳过（已跳过）/);
  assert.match(withSkipped, /已完成 2 个阶段/);
  assert.doesNotMatch(withSkipped, /work-stage-done-list/);
  ui.expandedDoneStagesByTask.g = true;
  assert.match(render(work), /work-stage-done-list[\s\S]*初稿[\s\S]*草稿/);
});

test('compact and staged goals preserve waiting, progress, quiet, completed and gate details', async () => {
  const { render } = await drawer();
  const allDoneStages = stages.map(s => ({ ...s, status: 'done' }));
  for (const steps of [[], stages]) {
    const draw = options => render({ tasks: [{ ...goal, steps, ...options }] });
    assert.match(draw({ status: 'waiting', waiting_reason: '待处理' }), /关闭任务[\s\S]*停止本群[\s\S]*待处理/);
    assert.match(draw({ stalled: true, liveness: { silent_ms: 180000 } }), /3 分钟没动静[\s\S]*resume-room-task/);
    assert.match(draw({ status: 'completed' }), steps.length ? /已结案（保留未完成\/跳过阶段真实状态）/ : /已完成交付/);
    assert.match(draw({ live_summary: '<汇总>', liveness: { state: 'working' } }), /shimmer-status">&lt;汇总&gt;/);
    assert.match(draw({ gate: { locked: true } }), steps.length ? /● 已完成当前阶段，等你确认/ : /● 等你确认/);
    const live = render({ tasks: [{ ...goal, steps }], live_executions: [execution('only')] });
    assert.match(live, steps.length ? /class="work-stage-live-list"/ : /class="work-stage-live-list is-flat"/);
    assert.doesNotMatch(live, /work-loose-list/);
  }
  assert.match(render({ tasks: [{ ...goal, steps: stages }] }), /阶段 2\/3/);
  assert.match(render({ tasks: [{ ...goal, steps: stages, status: 'completed' }] }), /已结案 · 完成 1\/3/);
  assert.match(render({ tasks: [{ ...goal, steps: allDoneStages, status: 'completed' }] }), /3\/3 阶段[\s\S]*已完成交付/);
});

test('wakeups retain pause metadata without goals and change menu scope when paired with waiting work', async () => {
  const { render } = await drawer();
  const active_wakeups = [{ id: 'w1', bot_id: 'b', revision: 7, note: '<稍后>', next_due: Date.now() + 3_660_000 },
    { id: 'w2', bot_id: 'b', next_due: 0 }, { id: 'w3', next_due: Date.now() + 600_000 }];
  const html = render({ active_wakeups });
  assert.match(html, /&lt;稍后&gt;[\s\S]*1h 1m 后/);
  assert.match(html, /pause-room-wakeup" data-wakeup-id="w1" data-bot-id="b" data-revision="7"/);
  assert.match(html, /即将执行[\s\S]*10m 后/);
  assert.match(render({ active_wakeups, tasks: [{ ...goal, status: 'waiting' }] }), /关闭此项[\s\S]*停止全部/);
});

test('work summary ranks waiting ahead of sessions and drops fast reads only when substantive work exists', async () => {
  const { context, room, ui } = await page();
  const fast = { name: '快读', phase: 'fast_read' };
  const live = { name: '执行', phase: 'session' };
  const waiting = { name: '答复', phase: 'waiting_input' };
  const input = [fast, live, waiting];
  const result = context.summarizeRoomWork(room, input);
  assert.equal(result.primary, waiting);
  assert.deepEqual([...result.items], [waiting, live]);
  assert.equal(result.headerText, '等待你的输入');
  assert.equal(result.actorLabel, '答复 等 2 位');
  assert.equal(result.isQuiet, false);
  assert.deepEqual(input, [fast, live, waiting]);
  assert.equal(context.summarizeRoomWork(room, [fast]).primary, fast);
  assert.equal(context.summarizeRoomWork(room, []), null);
  assert.equal(ui.roomWorkEpoch[room.id], undefined);
});

test('work epoch excludes old and far-future times, remembers quiet work and resets on status or text changes', async () => {
  const { context, room, ui } = await page();
  const now = Date.now();
  const item = { botId: 'b', name: 'B', phase: 'tool', text: '读取', startedAt: now - 100_000, updatedAt: now - 90_000 };
  ui.roomExecutions = [
    execution('one', { created_at: now - 110_000 }), execution('two', { created_at: now + 300_000 }),
    execution('done', { status: 'completed', created_at: now - 120_000 }),
    execution('unrelated', { status: 'failed', created_at: now - 500_000 }),
  ];
  const current = () => context.summarizeRoomWork(room, [item]);
  const first = current();
  assert.deepEqual([first.startedAt, first.liveCount, first.doneCount, first.progressPct, first.batchText], [now - 110_000, 2, 1, 33, '1 / 3']);
  ui.roomWorkEpoch[room.id].lastUpdateAt = now - 90_000;
  assert.equal(current().headerText, 'B 等待响应');
  assert.equal(ui.roomWorkEpoch[room.id].wasQuiet, true);
  item.text = '写入';
  assert.equal(current().isQuiet, false);
  ui.roomWorkEpoch[room.id].lastUpdateAt = now - 90_000;
  ui.roomExecutions[0].status = 'failed';
  const changed = current();
  assert.deepEqual([changed.batchText, changed.isQuiet, changed.progressPct], ['2 / 3', false, 67]);
  ui.roomExecutions = [execution('x'), execution('y')];
  assert.equal(current().batchText, '2 项并行');
});

test('room and hub histories share paging and retry controls but keep distinct navigation', async () => {
  const { context, room, ui } = await page();
  ui.detailTab = 'executions';
  for (const target of [room, { ...room, id: hubId }]) {
    const draw = () => context.renderDetailPanel(target);
    ui.roomHistoryPage = { id: 'other', items: [{ work_summary: 'wrong' }] };
    assert.match(draw(), /正在读取执行记录/);
    ui.roomHistoryPage = { id: target.id, items: [] };
    assert.match(draw(), /暂无执行记录/);
    Object.assign(ui.roomHistoryPage, {
      items: [{ kind: 'session', id: 'e', work_summary: '<执行>', status: 'running', bot_id: 'b' }],
      cursor: 'next', loading: true, error: '<重试>',
    });
    const html = draw();
    assert.match(html, /open-execution" data-kind="session" data-id="e"[\s\S]*&lt;执行&gt;[\s\S]*&lt;重试&gt;[\s\S]*room-execution-history/);
    assert.match(html, /more-room-executions" disabled/);
    assert.equal(html.includes('← 返回'), target.id === hubId);
  }
});

test('member drafts, shared library pins and archive controls are scoped to their room', async () => {
  const { context, room, ui } = await page();
  Object.assign(room, { mode: 'group', deletable: true, pins: [{ kind: 'file', id: 'f' }] });
  ui.detailTab = 'members';
  ui.roomMemory = { roomId: room.id, content: '旧内容', loaded: true, entry_count: 2 };
  ui.roomMemoryDraft = { roomId: room.id, content: '<未保存>' };
  ui.roomMemorySaving = true;
  const draw = () => context.renderDetailPanel(room);
  assert.match(draw(), /编辑成员[\s\S]*2 条[\s\S]*disabled>&lt;未保存&gt;[\s\S]*保存中…/);
  ui.detailTab = 'library';
  room.room_files = [{ id: 'f', name: '文档', revision: 4, ref: room.pins[0] }];
  assert.match(draw(), /文档[\s\S]*v4[\s\S]*data-action="unpin"/);
  ui.roomFiles = [{ id: 'other', name: '另一份', ref: { kind: 'file', id: 'other' } }];
  assert.match(draw(), /另一份[\s\S]*data-action="pin"/);
  ui.detailTab = 'pins';
  room.archived_at = '2026-01-01';
  assert.match(draw(), /data-action="unpin"[\s\S]*restore-room[\s\S]*delete-group/);
  ui.detailTab = 'members';
  assert.doesNotMatch(draw(), /编辑成员/);
});

test('bot details keep navigation, controls and escaped instructions apart from room subscriptions', async () => {
  const { context, room, ui, state } = await page();
  context.SummonAvatars = { defaults: () => ({}), normalize: obj => obj, render: () => '<i></i>' };
  const bot = { id: 'b', enabled: true, name: '伙伴', instructions: '<说明>' };
  state.bots = [bot];
  ui.detailTab = 'details';
  const html = context.renderDetailPanel({ ...room, mode: 'group' }, bot);
  assert.match(html, /back-to-room-details[\s\S]*&lt;说明&gt;[\s\S]*toggle-bot/);
  assert.doesNotMatch(html, /add-webhook/);
  assert.doesNotMatch(context.renderDetailPanel({ ...room, mode: 'direct' }, bot), /back-to-room-details/);
});

const question = { id: 'q', label: '选一个', mode: 'single', options: [
  { id: 'a', label: '<选项>', tone: 'primary', recommended: true }, { id: 'b', label: 'B', tone: 'danger' },
] };
const card = { id: 'p', prompt: { title: '<问题>', questions: [question] } };

test('single choice submits instantly unless the user supplies custom text', async () => {
  const { context, ui } = await page();
  ui.protocolReady = true;
  const draw = q => context.renderMessagePrompt({ ...card, prompt: { questions: [q] } }, [], { targetRoomId: 'room&1' });
  const html = draw(question);
  assert.match(html, /data-instant="1" data-target-room="room&amp;1"/);
  assert.match(html, /tone-primary[\s\S]*&lt;选项&gt;[\s\S]*推荐[\s\S]*tone-danger/);
  assert.doesNotMatch(html, /data-action="prompt-submit"/);
  const custom = { ...question, allow_custom: true };
  assert.match(draw(custom), /data-action="prompt-submit"[^>]*hidden disabled/);
  ui.promptDrafts.set(card.id, { q: { selected: [], custom: 'A & B' } });
  assert.match(draw(custom), /value="A &amp; B"[\s\S]*data-action="prompt-submit"[^>]* >提交选择/);
  ui.promptSubmitting.add(card.id);
  ui.promptDrafts.set(card.id, { q: { selected: ['a'] } });
  assert.match(draw(question), /aria-pressed="true" disabled[\s\S]*提交中…/);
});

test('multi-select and optional text obey readiness, select-all and busy state', async () => {
  const { context, ui } = await page();
  const prompt = { kind: 'permission', questions: [
    { ...question, mode: 'multi' }, { id: 'note', mode: 'text', label: '说明', required: false },
  ] };
  const draw = () => context.renderMessagePrompt({ ...card, prompt }, []);
  ui.protocolReady = true;
  assert.match(draw(), /1\. 选一个[\s\S]*>全选<[\s\S]*2\. 说明[\s\S]*填写 · 选填[\s\S]*disabled>确认授权/);
  ui.promptDrafts.set('p', { q: { selected: ['a', 'b'] } });
  assert.match(draw(), /取消全选[\s\S]*is-checkbox[\s\S]*data-msg-id="p" >确认授权/);
  ui.promptSubmitting.add('p');
  assert.match(draw(), /disabled>取消全选[\s\S]*disabled>提交中/);
});

test('secret cards never echo redacted responses, and skipped and closed cards remove input actions', async () => {
  const { context, ui } = await page();
  const secret = { ...card, prompt: { ...card.prompt, kind: 'secret', secret_target: { kind: 'hub_login' } } };
  const draw = answer => context.renderMessagePrompt({ ...secret, promptAnswer: answer }, []);
  ui.protocolReady = false;
  assert.match(draw(null), /prompt-secret-open"[^>]*disabled>登录/);
  assert.match(draw({ skipped: true }), /已取消本次隐私输入/);
  assert.match(draw({ closed: true, reason: '<结束>' }), /已翻篇[\s\S]*&lt;结束&gt;/);
  const redacted = draw({ answers: [{ question_id: 'q', redacted: true, custom_text: 'never-display' }] });
  assert.match(redacted, /••••••/);
  assert.doesNotMatch(redacted, /never-display|data-action=/);
  const response = { promptResponse: { prompt_message_id: 'p', answers: [{ selected_labels: ['是'], custom_text: '<附注>' }] } };
  assert.match(context.renderMessagePrompt(card, [response]), /已提交选择[\s\S]*是 · &lt;附注&gt;/);
});

test('relay notices keep source navigation, folded delivery revisions and escaped visible content', async () => {
  const { context, room, state } = await page();
  state.rooms.push({ id: hubId, members: ['user'] });
  const message = { id: 'm', clientId: 'local', delivery_meta: { result_id: 'fallback' }, card: {
    source_room_id: room.id, source_room_name: '团队', source_message_id: 'original', kind: 'relay', urgent: true,
    title: '<告警>', summary: '**消息**', delivery_meta: { result_id: 'new', result_revision: 4 },
    items: [{ summary: 'A', source_message_id: 'one', delivery_meta: { result_id: 'part' } }, { summary: '<B>' }],
  } };
  const html = context.renderHubNotificationBubble(message, hubId);
  assert.match(html, /data-result-id="new" data-result-revision="4"[\s\S]*message:local/);
  assert.match(html, /团队[\s\S]*is-urgent[\s\S]*&lt;告警&gt;[\s\S]*<strong>消息<\/strong>/);
  assert.match(html, /合并近 20 分钟内 2 条[\s\S]*data-result-id="part" data-result-revision="1"[\s\S]*data-msg-id="one"[\s\S]*&lt;B&gt;/);
  assert.match(html, /bubble-source-link[\s\S]*data-msg-id="original"/);
  assert.doesNotMatch(context.renderHubNotificationBubble(message, room.id), /bubble-source-link|>定位</);
});

test('mandate and reminder controls track explicit status and retain settled labels', async () => {
  const { context, room } = await page();
  const render = card => context.renderHubNotificationBubble({ id: 'm', card, content: 'fallback' }, room.id);
  const mandate = { kind: 'mandate', mandate_version: 5 };
  assert.doesNotMatch(render(mandate), /confirm_mandate/);
  assert.match(render({ ...mandate, status: 'open' }), /revoke_mandate[\s\S]*confirm_mandate[\s\S]*确认授权（v5）/);
  assert.match(render({ ...mandate, status: 'confirmed' }), /已授权生效[\s\S]*pause_mandate[\s\S]*revoke_mandate/);
  const reminder = { kind: 'reminder', created_from_at: '2026-01-01' };
  assert.match(render(reminder), /is-reminder[\s\S]*设于[\s\S]*fallback[\s\S]*snooze_reminder[\s\S]*data-card-action="ack"/);
  for (const card of [mandate, reminder]) {
    const html = render({ ...card, status: 'done', status_label: '<完成>' });
    assert.match(html, /bubble-settled-note">&lt;完成&gt;/);
    assert.doesNotMatch(html, /hub-card-action/);
  }
});
