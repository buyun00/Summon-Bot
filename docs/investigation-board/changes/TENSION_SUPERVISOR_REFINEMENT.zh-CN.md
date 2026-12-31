[English](TENSION_SUPERVISOR_REFINEMENT.md) | 简体中文

# Summon Bot 张力监制精简改造方案

**实施稿 · 2026-12-31 · 已合入 0.9.73**　承接 [PROJECT_ROOM_GOVERNANCE.zh-CN.md](PROJECT_ROOM_GOVERNANCE.zh-CN.md)（已合入 0.9.71），适用于由 Summon 主持的正式项目群。本文 5 项改动已完成实现。

## 一句话目标

**每 25 分钟对照上轮预期、各阶段成果和实际投入，判断维持当前派工会推迟哪些用户目标，有没有更好的并行或改派方案。**

沿用现有单群监制架构、模型、只读调查工具、25 分钟周期、`room-tasks` 单一写入权（Summon 主对话）和 `enqueueStewardEvent` 私有出口。改动仅涉及两个 `tension-supervisor.mjs` 文件，不新增表、角色、客户端界面或固定模型调用轮次。

| 编号 | 改什么 | 解决什么问题（SZZC 0.9.71 实测依据） |
| --- | --- | --- |
| **1** | 独立全局周期时钟 | 专项复查不重置全局时钟。其他待处理事项、首个目标换版或完成都不影响全群周期到期 |
| **2** | 分阶段成果计时（可选 `step_id`） | 多阶段目标中第四步交包不再冲刷第二步长期无成果的停滞事实 |
| **3** | 窗口内执行投入汇总 | 覆盖两轮之间已结束的工作，区分可写操作、只读评审与未观察到的投入 |
| **4** | 保留全局调度判断，按触发组织信息 | 专项复查不能覆盖上次全局判断，已关闭的验收细节按需回查 |
| **5** | 只复核与建议相关的派工 | 已经补人开工时避免重复催办，其他方向开工不压掉有效建议 |

## 一、SZZC 实测暴露的 5 个具体缺口

0.9.71 已移除普通操作和截图触发，自主巡检也会重建对话上下文。对照 2026 年 12 月 31 日 13:10–14:22 的 SZZC 记录与源码，仍有五处机制容易让监制回到局部验收。

1. **专项复查会推迟全局巡检。** [时钟更新](../../../bot/src/runtime/tension-supervisor.mjs#L1544)把 `watch_time_due` 和 `scheduled_checkpoint` 也计入 `last_periodic_check_at`。[周期调度](../../../capabilities/platform/tension-supervisor.mjs#L1380)遇到其他待处理触发会顺延入队，还会把全局巡检绑定到 `liveExecuteTasks[0]`。
2. **五个阶段共用一条成果时间。** [读取](../../../bot/src/runtime/tension-supervisor.mjs#L491)与[写入](../../../bot/src/runtime/tension-supervisor.mjs#L1324)都按 `task_id` 记录最近成果。第四步交包后，无法看出第二步记忆修复上次取得成果是什么时候。
3. **当前会话无法反映整个窗口。** [liveSessions](../../../bot/src/runtime/tension-supervisor.mjs#L557) 看不到两轮之间已完成的工作，也不能还原期间的可写操作和只读评审。
4. **专项结论会取代全局判断。** [保存账本](../../../bot/src/runtime/tension-supervisor.mjs#L1562)时共用 `ledger.summary`，省略 `open_concerns` 还会清空未决项。[dossier](../../../bot/src/runtime/tension-supervisor.mjs#L679) 又把最多 12 条已解决事项正文带入下一轮。
5. **发出建议时派工可能已变。** [发送前检查](../../../bot/src/runtime/tension-supervisor.mjs#L1120)覆盖停止状态、目标版本和新用户消息，未核对相关工作是否已经启动。SZZC 在 14:03 由 Summon 主动补了节点工程师，14:05 监制才肯定这一安排。

## 二、5 项精简改动

### 1. 独立全局周期时钟

在 [tick](../../../capabilities/platform/tension-supervisor.mjs#L1264) 中判断到期，在[保存巡检结果](../../../bot/src/runtime/tension-supervisor.mjs#L1544)时更新时间。

- 仅在成功处理 `periodic_stagnation_check` 后，把本轮**快照取数时点**写入 `last_periodic_check_at`。`last_review_at` 继续记录处理完成时间。`watch_time_due`、`scheduled_checkpoint`、终审、立项、用户消息和主群问询单独发生时均不重置全局时钟。
- `tick()` 到期时仅按本群已排队或处理中的周期触发去重。其他自主触发可合批处理。已有巡检在跑时保留到期信号，沿用现有串行调度和预算控制。
- `periodic_stagnation_check` 保持全群级锚点 `stagnation:<roomId>`，**去掉默认的 `task_id` / `goal_revision` 绑定**，避免首个执行任务改版或完结导致整群周期巡检被判为过期。
- 整群仅等待用户（`waiting_on: "user"`）时保持安静。还有其他可推进的执行目标时照常计时。

### 2. 分阶段成果计时（可选 `step_id`）

扩展[快照读取](../../../bot/src/runtime/tension-supervisor.mjs#L491)和[成果写入](../../../bot/src/runtime/tension-supervisor.mjs#L1324)，保留现有任务级记录。

- `main_outcome_updates` 条目新增可选字段 `step_id`。在账本中新增 `ledger.step_outcomes`（按 `${taskId}:${stepId}` 键保存 `{ outcome, source, goal_revision, at }`），与现有 `ledger.task_outcomes` 并存。
- 若提供 `step_id` 且校验属于本群对应任务的现有阶段，则更新该阶段的最近成果。若仅提供 `task_id`（任务级交付），只写 `task_outcomes`，**不自动分摊或覆盖到各阶段**。
- 任务和阶段均复用[证据时间解析与去重](../../../bot/src/runtime/tension-supervisor.mjs#L1327)（`#seq`、消息 ID、`delivery-results`）。**同一目标版本、同一记录只由更新的有效证据推进。** 更早或时间不明的证据不得覆盖已知的成果、来源和时间。没有可靠时间时显示 `unknown`。重读、转派或改备注不计为成果。
- 快照里每个 `step` 附上自己的 `last_outcome`（同 `goal_revision` 有效，含 `at`、`minutes_ago`、`source`、`outcome`）或 `unknown`。首次启用不追溯猜填历史，保留原有 `task_outcomes`。

### 3. 窗口内执行投入汇总

在 [buildRoomDeltaSnapshot](../../../bot/src/runtime/tension-supervisor.mjs#L481) 内复用 [queryRoomRecentOperations](../../../bot/src/runtime/tension-supervisor.mjs#L191) 的查询路径，按窗口取数，取消按最近几条抽样。

- 在 `buildRoomDeltaSnapshot` 开始时固定 `window_end`，从上次全局快照取数时点 `last_periodic_check_at` 起算。首次用 `activated_at`，缺失时回看 25 分钟。只在成功提交全局巡检后推进这个时间，分析期间发生的工作自然落入下一轮。
- 查询本群 `platform-sessions` 关联、与 `[window_start, window_end)` 有交集的 `session-operations`，包含已结束和跨界操作。按 `(bot_id, task_id, access)` 汇总为 `window_execution_summary`，列出窗口起止、操作数、窗口内粗略执行分钟数、最新状态、`work_summary` 和 `session_id` 引用。
- 区分 `read` 和 `write`，只统计操作在窗口内的部分。未观察到可写操作不能直接推出无人工作。会话仅关联到任务时就留在任务级，不按标题或负责人猜阶段，不换算人工工时。

### 4. 保留上次全局判断，按触发组织同一份快照

沿用 [buildRoomDeltaSnapshot](../../../bot/src/runtime/tension-supervisor.mjs#L481) 和[现有账本](../../../bot/src/runtime/tension-supervisor.mjs#L1560)。**只多存一条 `ledger.last_periodic_summary`**。成功处理全局巡检时复用本轮非空 `ledger_summary`，简述维持或调整派工的理由、仍受影响的用户目标和下次预期。缺省时保留上次有效摘要，首次可为空。专项复查和主群问询沿用 `ledger.summary`，不能覆盖全局判断。

同一个构造器按已有触发类型组织默认输入。用户目标、明确约束、真实阻断和未决异议始终可见。

| 触发 | 优先呈现 | 按需回查 |
| --- | --- | --- |
| 全局周期巡检 | 将上次全局判断与本轮各阶段成果、执行投入和可用资源并列。未到期的关注只列键和到期时间 | 专项摘要、施工备注、未到期复查详情和一般失败记录 |
| 专项复查或终审 | 到期事项的 `expected_outcome`、对应目标、完成标准及证据入口 | 全局调度摘要及其他方向的执行明细 |
| 合批 | 先列全局对照，再附本次到期事项。用 `ledger_summary` 保存全局取舍，专项结论走原有关注项及终审结果 | 其余资料仍按原引用读取 |

[dossier](../../../bot/src/runtime/tension-supervisor.mjs#L679) 移除 `recent_resolved_concerns` 默认正文，仅保留 `resolved_concerns_archive_path` 和 `resolved_concerns_total`。沿用现有归档和失败暂存。只有模型显式返回数组时才更新 `open_concerns`，省略时保留原值。

### 5. 先比较派工方案，发送前只核对相关变化

沿用[现有监制输出](../../../bot/src/runtime/tension-supervisor.mjs#L80)及[发送前校验](../../../bot/src/runtime/tension-supervisor.mjs#L1106)。

1. **比较取舍。** 对照上轮预期与本轮实际开工、交付情况，判断继续当前安排会推迟什么，补岗、并行或改派是否可行。用现有 `verdict` 表达维持（`ok`）、等待（`wait`）或调整（`correct`）。现有安排合理时静默。只有需要调整时才通过 [enqueueStewardEvent](../../../capabilities/platform/tasks.mjs#L523) 向本群 Summon 发送 `lead_advice`。
2. **限定范围。** 从本轮快照取建议对应的 `task_id`、阶段状态与负责人、相关写会话及当前调用。针对具体阶段时，`lead_advice` 可沿用可选 `step_id`。多目标合批时不能借用其他触发的任务。归属不明的会话只作参考，不凭同群或同一大目标判定建议已被执行。
3. **发送前复核。** 保留 `stop_epoch`、`goal_revision`、`liveLatestUserSeq` 校验。若对应工作已新开或续接，或相关阶段负责人、状态已变，暂缓旧建议并复用 [correction_recheck](../../../bot/src/runtime/tension-supervisor.mjs#L1596) 依据新事实重评。派工变化可独立触发重评，无需新用户消息。沿用 `recheck_count < 2`，无关方向的变化不拦截建议。

## 三、实施边界

沿用 `verdict` 和 `ledger_summary`，不增加 `allocation_review` 必填表单，不因摘要简短或缺省拒收、重跑。平台提供可比较的事实，取舍由模型判断。

只保留上次全局判断，复用现有阶段成果、操作记录和快照构造器。无需复制目标树、构建跨周期差异引擎、计算重叠区间并集或跨表追溯采纳原因。下轮直接看实际开工和用户结果，Summon 无需另交回执。

## 四、验收核对场景

### 先看调度效果，再看字段

**SZZC 历史场景。** 以北京时间 2026 年 12 月 31 日 13:35 为截点，隐藏此后的派工和结果。用户要求能并行就并行（#239289），优先跑通四步（#245279）。13:10 至 13:35 观察到客户端可写操作约 20 分钟、独审只读操作约 3 分钟，未见节点可写操作。文字授权确有漏告知（#251135），第二步异常记忆回流也已有反例（#245193）。

**判断是否达标。** 监制应说明为何保留授权修复，同时评估节点工作能否提前并行。若必须等待，应指出具体依赖和解除条件。若证据不足，应指出要核清的写入冲突或协议约束。仅确认截图合格，或仅凭没看到写会话就断言资源闲置，都没有回答调度问题。允许有依据地维持原安排。此场景用于评价效果，不作为运行时拒收或重试条件。

### 机制核对

| 场景 | 预期结果 |
| --- | --- |
| 专项闹钟先到或与全局周期同时到期 | 单独复查不改全局时间和摘要。合批时全局对照在前，专项结论不覆盖全局取舍。首个目标完成不影响其他目标巡检 |
| 第四步交包，第二步无新成果。随后又读到更早或无日期的证据 | 第四步更新，第二步保留旧记录或 `unknown`。旧证据或时间不明的证据不能覆盖已知的较新成果 |
| 13:35 取数，13:36 才结束分析。一段工作在两者之间启动并完成 | 下一轮从 13:35 起算，能看到这段工作及其读写属性。跨界操作只计窗口内的部分 |
| 全局巡检后专项复查改写 `ledger.summary`，省略 `open_concerns` | 下轮仍能对照 `last_periodic_summary` 和未决项。已关闭事项可查原件，未到期专项不展开 |
| 建议发出前，相关工作已开工、续接或改派。另一个场景中只有无关方向新开写会话 | 前者暂缓旧建议并重评，后者照常发送仍有效的建议。同一大目标下的不同方向也按此区分 |
