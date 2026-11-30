# Summon Bot 轻量 Pi 工作会话、主对话护栏与升级监控方案

设计方案，2026-12-01。基线基于仓库 `0.7.16`（build `223`，[release.json](../release.json)）及正式数据根 `D:/Relay-Bot-data` 的真实运行记录。[系统总体架构](ARCHITECTURE.zh-CN.md) · [模型路由与执行连接](MODEL_CONNECTIONS.zh-CN.md)

## 1. 背景与实测问题

对 `D:/Relay-Bot-data/capabilities/chatroom/state.sqlite`、`usage.sqlite` 及各 Bot 状态库的实测分析显示，当前运行体系存在明显的两极分化与“中间层断层”：

- **全平台 506 次工作会话分布**：`exec` 445 次（88.0%）、`agy` 57 次（11.3%）、`pi` 仅 3 次（0.6%，且 2026-11-27 后归零）、`codex` 1 次（0.2%，仅自检）。
- **主对话吞掉大量多步脏活**：以 `room-default-bot-maintenance` 的“改 Bot 头像颜色”两轮对话为例，主对话在单轮内自己跑了 73 次模型调用（第二问 56 轮）、连续发起 28 次 `open_session(engine:"exec")` + 7 次 `save_file` + 37 次 `read`，单轮上下文从 `13.4k` 膨胀至 `103.5k` token（累计消耗 391 万 input token），卡住主对话约 4 分钟；全程 `pi` 和已启用的 `codex` / `agy` 均为 0 次。
- **全量 220 次主对话 run 的有效 `exec` 次数分布**（剔除参数校验失败的无效重试）：

| 单次 run 实际 `exec` 次数 | run 数 | 占全部 run | 占「用过 `exec` 的 126 次」累计 | 典型行为 |
| --- | ---: | ---: | ---: | --- |
| `0` 次 | 94 | 42.7% | — | 纯对话、`read`/`find`、直接派外部引擎 |
| `1` 次 | 37 | 16.8% | 29.4% | 单次状态/进程/`git status` 速查 |
| `2` 次 | 21 | 9.5% | 46.0% | 版本 + diff 核对、提交 + 远端核对 |
| `3` 次 | 25 | 11.4% | 65.9% | 三步确定性核查（流水线 → API → 资产） |
| `4` 次 | 9 | 4.1% | 73.0% | 分水岭：一半固定四步核查，一半开始探索试错 |
| `5` 次 | 11 | 5.0% | 81.7% | 多步连续翻找定位或反复核验 |
| `6+` 次 | 23 | 10.4% | 100.0% | 基本失控（最高单轮 23 次 `exec`） |

### 四个直接根因

1. **`pi` 定位被过度收窄**：[engine.mjs](../bot/src/agent/engine.mjs#L123-L133) 与 [contract.mjs](../capabilities/platform/contract.mjs#L160) 将 `pi` 限定为“仅作轻量长文/笔记整理”，导致“杀鸡不用 `codex`/`agy`，但又不是一两步工具能解决的小事”全部落回主对话。
2. **主对话无连环 `exec` 护栏**：`pi` 反而有 24 步工具上限，而主对话没有任何连续 `exec` 刹车机制，仅靠提示词软约束挡不住“温水煮青蛙”式追击命令；同时部分 `open_session(exec)` 后主对话紧接反复 `read(session)` 同步轮询，以及模型误传 `{command}` / `{shell, script}` 触发 `invalid_exec_input` 反复重试，进一步放大轮次。
3. **监控对 `pi` 失明**：现有 [TaskObserver](../bot/src/runtime/task-observer.mjs) 仅接入了 `ExecRunner` 的 `onObserverSignal`（[index.mjs](../capabilities/gateway/index.mjs#L195)），未接入 `pi` 会话，且仅跟踪绑定了正式 `RoomTask` 的会话；`pi` 自身也缺少早退升级机制。
4. **高频原子能力缺口**：例如 [contract.mjs](../capabilities/platform/contract.mjs#L454-L476) 中的 `configure_bot` 未开放 `avatar` 字段，迫使简单运维操作退化为翻源码 + 调本地网关 API 的多步脚本折腾。

---

## 2. 三层执行分工模型

保留 `pi` 作为零额外基础设施成本的轻量工位，与主对话、外部重型工作引擎形成清晰三层分工：

| 层级 | 运行载体与成本 | 职责边界 | 典型场景 |
| --- | --- | --- | --- |
| **① 主对话** | `conversation`（聊天 API） | 前台沟通、意图判断（`inquiry` / `execute`）、平台原子工具、任务拆解、审活与升级裁决、极少量确定性速查 | 群聊问答、`manage_settings` / `configure_bot` / `update_task`、1–3 步确定性 `exec` 速查 |
| **② 独立 Pi 工作会话** | `pi_session`（聊天 API，进程内直启，不耗订阅额度） | 轻量多步小任务：隔离上下文脏数据、不阻塞前台主对话；**不承担**复杂跨文件编码、diff 重构与深度代码检索 | 3–10+ 步本机/远端只读排查、日志与状态核对、CI/发版资产盯盘、一次性维护小脚本、多文档阅读整理 |
| **③ 外部工作引擎** | `work_engines`（`codex` / `agy` 等订阅额度引擎） | 完整代码工具链（代码搜索、diff 编辑、持久终端、构建调试）驱动的重活 | 跨文件读改源码、功能开发与多端同步、复杂故障根因深挖、从 `pi` 升级接棒的棘手任务 |

---

## 3. 主对话连环 `exec` 两段式护栏（4 软 / 10 硬）

主对话跨 run 不会继承上一轮的工具试错记录（[room-history.mjs](../bot/src/context/room-history.mjs#L107-L120)），但**同一唤醒周期内**连刷 `exec` 会让当轮上下文带着完整群历史雪球式膨胀并锁死前台对话。

### 3.1 计数口径

- **按单次唤醒周期计数**（挂在 [engine.mjs](../bot/src/agent/engine.mjs#L303-L308) 的 `currentCycleKey` 上，每当新消息或异步回执开启新一轮推理循环时归零），避免跨阶段长协作 run 误触发。
- **仅计入有效派发**：只统计 `open_session(engine: "exec")` 且实际派发成功（非参数校验失败）的次数；`read` / `find` / `send` / `update_task` / `open_session(pi | work_engines)` 均不计入此预算。

### 3.2 阶梯策略

| 本周期有效 `exec` 序号 | 行为 | 目的 |
| --- | --- | --- |
| **第 1–3 次** | 正常放行，无附加提示 | 无感覆盖 ~66% 的日常短速查与单次重试 |
| **第 4 次（软提醒）** | 正常执行，在工具返回 JSON 中附加 `main_exec_notice` 提示 | 留出充足余量：若剩 1–2 步即可干净收尾则继续做完；若发现已进入连续摸索/写脚本，主动收口并整包委派给 `pi` 或 `work_engines` |
| **第 5–9 次** | 允许继续收尾（可在第 7 次附一次简短余量提示，可选） | 避免刚提醒完一步就被迫中断，保留弹性空间 |
| **第 10 次（硬截断）** | 在 `engine.mjs` 拦截并直接返回工具错误 `main_exec_budget_exceeded`（本周期实际最多执行 9 次） | 兜底防失控，强制将已有线索打包转交 `pi` 或 `work_engines`，禁止继续把主对话当交互终端 |

> 触发 `main_exec_budget_exceeded` 时，主对话仍可自由调用 `open_session(pi | work_engines)`、`read`、`send`、`update_task` 等全部其他工具，仅阻断继续新增主对话 `exec`。

### 3.3 配套降噪优化

- **`exec` 参数容错**（[exec-runner.mjs](../capabilities/services/exec-runner.mjs#L536-L548)）：
  - 当传入 `{ command: "..." }` 且无 `shell`/`script`/`engine` 时，自动视同 `{ shell: command }`；
  - 当同时误传 `shell` 为解释器名（如 `"pwsh"` / `"powershell"` / `"bash"` / `"sh"`）且 `script` 为多行内联命令而非 `scripts/*.mjs` 路径时，给出清晰单行修正指引或直接归一化，避免同类参数错误连撞 4–5 轮。
- **强化不轮询纪律**：保持 `open_session` 返回的 `next_step` 提示，并在系统提示词中强调 `open_session(exec)` 若需多步串联应交给 `pi`，单次派发后优先带 `end_turn: true` 等自动回执，不连刷 `read(session)` 干等。

---

## 4. `pi` 定位复权与内生早退升级协议

### 4.1 定位与提示词调整

同步更新以下位置对 `pi` 的描述：
- [engine.mjs](../bot/src/agent/engine.mjs#L123-L133)（`roomProtocolCompact` 与 `workSessionPrompt`）
- [contract.mjs](../capabilities/platform/contract.mjs#L160)（`sessionEngine` 与 `open_session` 描述）
- [capabilities/models/service.mjs](../capabilities/models/service.mjs#L692)（模型自动推荐中 `pi_session` 角色定位）

核心定位改为：
- **`pi` 适用场景**：轻量多步小任务、本机/远端状态与日志排查、CI/发版核验、一次性维护小脚本、多文档阅读整理（隔离上下文、省工作引擎额度）。
- **硬边界保持不变**：严禁在 `pi` 内嵌套拉起 `work_engines` 或子 `pi`（[platform.mjs](../capabilities/platform/platform.mjs#L1416-L1425)），严禁 `exec sleep` 轮询，严禁直接对群 `send` 或修改平台系统配置（[engine.mjs](../bot/src/agent/engine.mjs#L189)）。

### 4.2 轻量步数预算（替代原 24 步无预警硬墙）

在 [engine.mjs](../bot/src/agent/engine.mjs#L193-L199) 将 `pi` 单轮工具步数调整为两段式：

- **第 10 步（软检查点）**：工具正常返回并附 `pi_step_notice`——提醒已执行 10/16 步，立即自评：能否在剩余步数内干净收尾？若已发现涉及多文件源码排查/修改、或同一障碍反复卡住，直接早退交卷并建议主对话升级外部工作引擎。
- **第 16 步（硬上限）**：返回 `pi_step_limit`，要求立即汇总已知事实、盲区与升级建议交卷，不再继续空转。

### 4.3 `pi` 早退与标准交卷格式

在 `workSessionPrompt` 中明确 `pi` 发现以下任一情形应**主动早退，不硬撑**：
1. 任务需要跨文件源码检索、多处代码编辑或复杂 diff 验证；
2. 同一目标连续 2–3 次尝试不同命令仍报错，或缺少高阶交互/调试工具；
3. 实际范围显著大于初始派单时的轻量小任务预期。

交卷时统一拆清四段信息（便于主对话直接打包升舱，不浪费已做侦察）：
1. **已核实事实与证据**（关键路径、命令结果、报错原文）；
2. **盲区与已排除死胡同**（试过什么失败了、原因是什么）；
3. **当前产出/状态**（若已部分或全部完成）；
4. **升级建议**（明确给出「无需升级 / 建议升级 `codex`/`agy`」及建议接手起点）。

---

## 5. 双轨监控与主对话事件驱动升级闭环

`pi` 绝不是“派出去就不管”，但也不能靠主对话定时 `read(session)` 轮询盯盘（否则会反向污染主上下文）。采用 **“0-token 确定性哨兵 + TaskObserver 接入 + 事件驱动唤醒主对话”** 的双轨机制：

```mermaid
flowchart LR
  Main["主对话 (休眠等待)"] -->|"open_session(pi)"| Pi["独立 Pi 工作会话"]
  Pi -->|"正常完成 / 主动早退 / 达16步"| Receipt["call.receipt 回执"]
  Pi -->|"工具进展/报错信号"| Watchdog["确定性哨兵 (0 token)"]
  Pi -->|"挂有 RoomTask 时"| Obs["TaskObserver (进展面板)"]
  Watchdog -->|"连败3次 / 调用风暴 / 原地打转"| Alert["私有警报 (task.alert / session.alert)"]
  Obs -->|"drift / stall"| Alert
  Receipt --> Main
  Alert -->|"仅私下唤醒归属主对话"| Main
  Main -->|"轻偏航"| Steer["send_input(steer) 纠偏 Pi"]
  Main -->|"确凿超能力/卡死"| Upgrade["stop_session(Pi) + 打包线索升舱 work_engines"]
  Main -->|"正常试错"| Ignore["忽略继续观察"]
```

### 5.1 轨道 A：确定性异常哨兵（0 token 成本，全覆盖所有 `pi` 会话）

在 `bot/src/agent/engine.mjs` 的 `isPiSession` 执行循环中维护极轻量的滑动统计（纯内存计数，不触发额外模型调用），实时检测三类明确异常：

1. **连续失败风暴**：工具/`exec` 连续失败 **3 次**，或最近 6 次工具调用中失败 **≥ 4 次**；
2. **调用风暴 / 久跑未收敛**：工具调用到达第 **10 步** 且其中 `exec` 次数 **≥ 6 次** 仍未收敛；
3. **重复打转**：连续 **3 次** 出现相同错误码，或连续提交高度相似的 `exec` 命令摘要/前缀。

冷却规则：同一会话同一种异常类型设置冷却期（如 90 秒，且单会话至多吹哨 2 次），防止警报刷屏。

### 5.2 轨道 B：接入现有 `TaskObserver`

在 [engine.mjs](../bot/src/agent/engine.mjs#L859-L868) 与 [bot.mjs](../bot/src/runtime/bot.mjs) 的 `pi` 生命周期节点补齐 `runtime.taskObserver?.onSignal(sessionId, signal)` 调用：
- `pi` 启动时发 `{ type: 'started', engine: 'pi', program: work_summary }`；
- 每次工具调用结束发 `{ type: 'tool', engine: 'pi', tool, phase, status, command, text }`；
- `pi` 结束时发 `{ type: 'finished', engine: 'pi', status, duration_ms, resultPreview, error }`。

这样挂在正式 `RoomTask` 下的 `pi` 会话会自动出现在任务玻璃盒的实时进度中，并受 `TaskObserver` 统一监督。

### 5.3 私有警报投递与主对话裁决

- **有绑定 `RoomTask`**：直接复用 [tasks.mjs](../capabilities/platform/tasks.mjs#L683-L772) 的 `deliverTaskAlert(taskId, alert, { sessionId })`，通过现有私有 `task.alert` 事件唤醒发起该 `pi` 会话的归属 Bot 主对话。
- **无 `RoomTask` 的临时轻量 `pi`**：新增同构私有事件 `session.alert`（写入 `platform-events` 并经 `deliveries.enqueue` 仅投递给发起该 `pi` 的 `ownerBot` 对应房间主对话，群聊不可见），携带字段：`session_id`、`engine: "pi"`、`kind`（`failure_streak` | `call_storm` | `loop_stall`）、`severity`、`step_count`、`recent_steps`（最近 4 步摘要与报错）、`summary` 与 `guidance`。
- **主对话唤醒后的工位内闭环**（写入 `chatMainBrainPrompt`）：
  1. 误报或正常收敛中的试错 → 保持静默忽略；
  2. 方向小偏 → `send_input(target: session_id, kind: "steer", ...)` 给 `pi` 纠偏；
  3. 确认超能力/死胡同/调用风暴 → `stop_session(target: session_id)` 终止 `pi`，读取其末尾输出或警报中已核实线索，直接 `open_session(engine: 首选工作引擎)` 升舱接棒，群内保持静默，待真正完成后一次性交付用户。

---

## 6. 顺手补齐：原生 `configure_bot` 支持头像颜色/形状

当前网关 HTTP 层已具备 [saveAvatar](../capabilities/gateway/api.mjs#L54-L60) 与 [avatarOf](../capabilities/shared/validation.mjs) 校验逻辑，但工具契约 `configure_bot` 未开放 `avatar` 字段，导致改 Bot 颜色只能绕行脚本调 HTTP API。

- 在 [contract.mjs](../capabilities/platform/contract.mjs#L454-L476) 为 `configure_bot` 增加可选 `avatar` 字段（支持 `{ color?, shape? }` 等与 `avatarOf` 一致的纸片头像结构，或颜色名快捷归一化）；
- 在 [platform.mjs](../capabilities/platform/platform.mjs#L1929) 与 [capabilities/bot-management/service.mjs](../capabilities/bot-management/service.mjs) 中允许 `configure_bot` 直接走 `avatarOf(args.avatar, current.avatar)` 更新并递增 `revision`，同时与 [api.mjs](../capabilities/gateway/api.mjs#L338-L341) 保持一致的存储口径。

---

## 7. 实施改动清单与交付节奏

本方案全部位于后端运行时、协议契约与提示词层，不涉及四端客户端 UI 改动：

| 模块文件 | 改动内容 |
| --- | --- |
| [bot/src/agent/engine.mjs](../bot/src/agent/engine.mjs) | 主对话单周期 `exec` 计数与 `4 软 / 10 硬` 护栏；`pi` 定位与早退升级提示词；`pi` `10 软 / 16 硬` 步数预算；`pi` 0-token 异常哨兵与 `TaskObserver` 信号上报；主对话 `session.alert` / `pi` 升级裁决提示 |
| [bot/src/runtime/bot.mjs](../bot/src/runtime/bot.mjs) | `pi` 启动/结束生命周期接入 `taskObserver.onSignal`；无 `RoomTask` 时的 `session.alert` 私有事件投递 |
| [capabilities/platform/contract.mjs](../capabilities/platform/contract.mjs) | 更新 `sessionEngine` / `open_session` 对 `pi` 的定位描述；为 `configure_bot` 增加 `avatar` 字段 |
| [capabilities/platform/platform.mjs](../capabilities/platform/platform.mjs) & [capabilities/bot-management/service.mjs](../capabilities/bot-management/service.mjs) | 支持 `configure_bot` 更新 Bot 头像颜色/形状；支持投递无任务归属的 `session.alert` 私有事件 |
| [capabilities/services/exec-runner.mjs](../capabilities/services/exec-runner.mjs) | 兼容 `{ command }` 误传并优化 `invalid_exec_input` 提示，减少无效报错重试 |
| [capabilities/models/service.mjs](../capabilities/models/service.mjs) | 同步更新自动推荐模型提示词中 `pi_session` 的场景说明 |

落地交付节奏：先完成上述服务端改动，外部开发可通过 `npm run release:web` 同步至本机运行中的 `summon-runtime` 在唯一入口观察实际分流与升级效果；验证定稿后再递增版本号提交推送，由 GitHub Actions 统一出包。
