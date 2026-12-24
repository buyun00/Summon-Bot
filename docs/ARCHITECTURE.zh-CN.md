[English](ARCHITECTURE.md) | 简体中文

# 系统总体架构

Summon Bot 把长期协作放在群里。一个成员可以在群里接下“把这份战报导出成 HTML”，交给本机工作引擎制作，期间继续听取用户补充的要求。群保存共同说过的话，Bot 持有长期职责和资料，工作会话记录一次执行的输入、进展和结果。Windows 和 macOS 桌面端内嵌本机运行时，普通网页、SwiftUI iOS 和 Compose Android 访问所选实例。[桌面宿主](../desktop-tauri/) · [Web 入口](../web/backend/server.mjs) · [网关与运行时装配](../capabilities/gateway/index.mjs)

## 模型负责判断，平台负责哪些事

模型需要原始资料、可用工具和真实工作区来判断该做什么。程序能可靠核对的是成员身份、授权范围、消息与任务版本、停止状态和资源上限。把自然语言含义留给模型，避免同一句“先看看”在不同情境下被硬编码成同一种动作。

- **群应该隔离注意力，而不是隔离智慧。** 各群独立维护对话上下文、目标、在途任务、责任分工和临时关注点。同一用户的知识、经验、工作史和服务器部署说明默认跨群可查，AI 和工作引擎按需回查原件。查阅权限、上下文组装、规则适用范围和行动授权分别判断，遵循[最高架构红线第 2 条](../AGENTS.md)。
- 群内公开消息通过 `send` 发出。主对话派发重型工作，Pi 工作会话遵守 `pi_nesting_forbidden`。
- 连续执行或重复读取时，提醒模型重新评估方法。上下文窗口、网络与上传限制、进程回收、后台预算和防循环唤醒由运行时处理。

设计背景见[为什么这样设计](DESIGN_DECISIONS.zh-CN.md)。

## 一条群消息怎样变成工作

| 环节 | 以导出战报为例 | 实现入口 |
| --- | --- | --- |
| 收到请求 | 客户端用 `clientId` 发送消息。断线重试时，群服务按房间、发送者和这个 ID 查找已写入的消息，可以返回原回执。 | [ChatroomService.send](../capabilities/chatroom/service.mjs) |
| 决定谁接 | 收到消息的成员各自独立快读，围绕“多想一次能否改变决定”输出多目标分发列表（`main` / `team_management` / `progress` / `research` × `record` / `wake` / `hint` / `interrupt`），并在需要时登记独立升档（`elevated_effort`）。 | [快读路由](../bot/src/runtime/fast-read.mjs) · [判读与多目标](../bot/src/runtime/fast-read-decision.mjs) |
| 开工 | 接手的成员在工作入口经过统一边界检查（目标版本 `goal_revision`、`stop_epoch`、用户授权范围及未决/争议大范围提议约束）后，通过 `open_session` 启动后台工作，同时区分引发消息与目标原始用户消息，并向执行端注入三层交接信息与首个反馈点。 | [派工契约](../capabilities/platform/contract-work.mjs) · [会话与边界检查](../capabilities/platform/session-preparation.mjs) · [提议与异议](../capabilities/platform/cognition-decisions.mjs) |
| 交付 | 常规命令与心跳由程序记账消化，不连环唤醒模型；关键失败、里程碑或首个可见成果关联产物版本回到关注成员。若目标范围变化或续接原生会话，`send_input` 与引擎启动会自动向原会话显式送达变更摘要、原话引用、生效约束与已撤销做法。 | [执行回执](../capabilities/platform/execution-receipts.mjs) · [追加输入同步](../capabilities/platform/execution-input.mjs) · [引擎续接装配](../capabilities/services/exec-launch.mjs) |

如果用户在制作中补一句“导出时再加一列”，快读会按职责把变更送达相关主对话或工作对话，接手成员通过 `send_input` 把最新 `goal_revision` 变更明细与原话引用送回原会话；纯粹的“？”催进度不会覆盖原始目标。[快读结果](../bot/src/runtime/fast-read-decision.mjs) · [原话溯源](../capabilities/platform/cognition-origin.mjs) · [运行中输入](../capabilities/platform/contract-work.mjs)

### 为什么“我来查”之后还要继续运行

短答发完后再让模型判断是否结束，会多用一轮推理。曾考虑在一轮只调用 `send` 时自动收尾，但真实对话里出现过先说“我来查”、下一轮才打开工作会话的顺序。发送成功能证明用户收到一句话，接下来是否还有工具要用，得由这一轮的负责人表达。

发言或派工时可以显式请求 `end_turn`。运行时还会检查有没有新输入、工具是否报错、发出的消息是否已写入消息库（含消息 ID），以及本轮派工是否受理。结束当前回合后，后台工作仍有自己的完成回执。[参数定义](../capabilities/platform/contract-rooms.mjs) · [收尾条件](../bot/src/agent/turn-results.mjs)

### 两个成员能否同时调查

群活动序号曾把并行开工也视为冲突，先启动的工作可能挡住另一个成员的只读调查。现在快读根据职责和在途会话判断是否重复介入。建 Bot、建群和修改成员仍检查并发结构变化。普通 `open_session` 可以并行启动，内核不再对工作区加整仓写锁；跨端或共文件协作由编排层划清边界，并由 Task Observer 监控异常冲突。[群活动检查](../capabilities/platform/room-activity.mjs) · [任务观察轨](../bot/src/runtime/task-observer.mjs)

### 主对话和并行工作对话

每名成员在每个群有一条核心主对话，负责理解意图、公开沟通和决定方向。复杂判断可以在原上下文内提高推理深度。配人、核对进度和调研可按事项 `matter_key` 在 `team_management`、`progress` 和 `research` 中并行处理。

- **群状态摘要（单一事实投影）**：每次上下文组装直接从群成员、目标、在途会话、提议与异议、未决问题、交付版本、临时关注点及更新阻塞记录生成紧凑可恢复的 `room_state_summary`，无需成员之间反复长文复述状态。[群状态摘要](../capabilities/platform/room-state-summary.mjs) · [统一分发](../bot/src/runtime/dispatch.mjs)
- **按需只读研究助手**：需要查源码或深度对比时，平台结合是否需读工程原件、可用工作区、研究价值与配额在增强推理与硬只读工作引擎之间择优（记录明确的选择/降级原因），研究结论交回原核心主对话，不再单独对外作承诺或另起竞争工程线。深度研究引擎不设总墙钟时长上限，按执行器真实工作活性防假死（区分真实工具/输出进展与保活心跳）、纳入 `TaskObserver` 观察与手动停止范围、并与主任务停滞巡检解耦。[深思后端解析](../capabilities/models/deep-resolver.mjs) · [成员级深思状态](../bot/src/runtime/deep-track-state.mjs) · [只读引擎研究](../bot/src/runtime/deep-engine-runner.mjs)
- **外挂图板与同模型瞬时旁路审图**：群附件、工作区图片与 `room_pins` 参考图在主对话及全部辅助对话中一律以轻量文本句柄呈现，主上下文保持 100% 纯文本纯追加（彻底移除 `8→4` 图片水位线与原地裁剪）。需要审图或对比参考图时，主对话、`pi_session` 与辅助模型（含张力监制、`TaskObserver`、`RoomDreamer` 等）共用统一工具 `inspect_visual`，使用当前主力多模态模型发起瞬时旁路视觉调用，并将结论与客观文件更新时间写入外挂图板（文件更新后客观标注更新时间，不程序强行作废旧结论）。[外挂图板](../capabilities/platform/visual-shelf.mjs) · [旁路审图](../bot/src/runtime/visual-inspector.mjs)

### 任务进度、张力监制与执行授权

一个群可以有多个并行目标，`room-tasks` 作为单一任务真相源永不物理删除（顶部任务栏清屏由 `panel_hidden_at` 控制，用户打回重开在原记录原地推进 `goal_revision`，无损保留红线、偏好与已否决路线）；执行轮次、返修与无任务独立会话作为独立原始事实按 `task_id` 关联。`TaskObserver` 先记录心跳和计数，遇到进展变化、重复错误、失败或新产物时再交给观察模型。张力监制通过外挂持久化监制账本（Supervisor Dossier）+ 极薄增量维护用户红线与未闭环关注项（废除重型历史滑窗裁剪，且第 0 条静态锚点不内嵌可变全局画像），对所有正常完成任务逐项做收尾审计并在无活跃执行任务时干净休眠。[任务记录](../capabilities/platform/tasks.mjs) · [任务观察](../bot/src/runtime/task-observer.mjs) · [张力监制](../bot/src/runtime/tension-supervisor.mjs)

平台在 `open_session`、`send_input` 与直写附属代码工作区共享同一条**工作入口边界检查**：严格硬守用户明确边界（`discuss_only`、`partial_sample` 未扩权、用户 `rejected` 否决、未解决的用户异议与锁定阶段门禁，非用户证据或同伴反馈绝不可覆盖用户否决）；在用户已明确授权全面执行（`full_execute`）时，AI 内部 `pending_review`、同轮提议或纯 Bot 异议以**软提醒（`proposal_notices`）**告知主对话，由 AI 自行权衡是先收齐反馈/做小样还是直接推进。只读调研（`access:"read"`）与局部小样（`sample_scope:true`）可随时并行；交付与用户采纳分开记账，版本被否决时自动重开受影响选择。[提议与边界检查](../capabilities/platform/cognition-decisions.mjs) · [任务更新与重开](../capabilities/platform/task-update.mjs)

### 群工作区和项目工作区

每个群有自己的 `ws-room-<roomId>`，位于 `<SUMMON_DATA_ROOT>/workspace/rooms/<roomId>/`。`docs/` 保存协作文档（含 `CURRENT.md`），写入经统一按路径互斥的原子写入口（并发冲突中止旧写并重读，零语言硬编码与格式锁，`RoomDreamer` 整理前先读原文并具备完整重写权）；`refs/` 存放参考资料，`artifacts/` 存放产物。文档按标题和路径建立索引。普通群可以通过 `attached_workspaces` 挂接多个工程，`save_file` 支持工作区之间的复制。

执行会话通过 `SUMMON_ROOM_WORKSPACE`、`SUMMON_CODE_WORKSPACE`、`SUMMON_ATTACHED_WORKSPACES` 和 `SUMMON_MOUNTED_WORKSPACES` 获取工作区信息。审阅用的[画布](ROOM_CANVAS.zh-CN.md)留在群工作区，工程目录只需承载项目本身。

### 记忆的作用范围

`record_memory` 按主题维护记录，写入时检查并发修改和明文凭据。个人画像、群近期摘要帮助接续对话。项目资料、经验、知识库和私有笔记提供目录、摘要与原文入口，便于按需回查。

存放位置决定资料由谁维护、默认在哪个上下文出现。即使部署说明只保存在一个群的工作区，其他群也应能按需找到并读取获准的原件，无需复制到全局目录或等待后台整理。资料保留来源、适用环境和版本，供 AI 判断是否适用。用户明确指定的私密范围、实际访问授权和宿主目录保护始终生效，凭据使用句柄，明文密钥必须脱敏。

- **全局层（Host Global，仅 Summon / 群主 / `RoomDreamer` / 用户可写）**：`host-profile.md`（仅存跨一切项目成立的个人偏好与无条件通用底线，不混入单仓/特定平台规则）保留在上下文并附完整档案入口，通知静音偏好独立存为结构化 `config/surface-mute-rules.json`；`host-experience.md`（跨项目工具/资源取向与宿主机避坑）与 `knowledge/` 长青手册一律以**目录 + 简要摘要 + 完整文件路径**交付，按需直读全文；`capabilities-memory.json` 存客观工作引擎与可执行本机 CLI；直连搜索优先级与禁用清单由 `model-connections.json` 的结构化 `searchRouting` 控制。后台 `RoomDreamer` 的 `dream:*` 张力与前台 Bot 完全隔离，各群 `consolidate` 并行执行，`promote:global` 按不可变候选 ID 原子批次认领扣减，无截断与 409 冲突。
- **项目 / 群活体层（Room Scope，同群成员与工作引擎共读）**：每个群绑定一份 `memory/rooms/<shortKey>.md` 项目活规矩板（8 位短键或内置群名），在对话上下文以目录摘要与完整文件路径注入，并在启动工作引擎时自动挂载 `SUMMON_PROJECT_MEMORY_FILE`；短期群摘要（`room-public-history`）保留在上下文并附覆盖序号 `sequence` 与原始群历史回查入口；单项目大型专题文档归档在 `knowledge/projects/<slug>/`，归档失败时整批暂缓原记忆覆写直至重试点落盘成功。
- **专员个体层与临时关注点（Bot Private + Scoped Focus）**：`bots/<id>/skills/` 保存稳定岗位手册；`.local/memory/` 注入完整目录索引（显式摘要/标题 + 路径）；按群与事项设置的临时关注点（`set_temporary_focus`）和专员自登记关注项（`register_watch`）通过独立版本号随 `state_diff` 下发并随事项结束清除。[统一记忆内核](../capabilities/memory/store.mjs) · [RoomDreamer](../bot/src/runtime/room-dreamer.mjs) · [上下文拼装](../bot/src/context/prompt-context.mjs)

## 状态由谁保存

| 范围 | 保存什么 | 实现入口 |
| --- | --- | --- |
| 群与平台 | `capabilities/chatroom/state.sqlite`（启用 `auto_vacuum=INCREMENTAL`）保存群、成员关系、消息，以及平台调用、任务、会话与待办队列（投递与等待按 ID 引用、结算即出队）；二进制及大文本文件按 SHA-256 内容寻址去重落盘至 `capabilities/chatroom/file-blobs/`；超大工具/回执/研究报告输出无损落盘至独立的 `capabilities/tool-spills/`（按单文件容量/时间滚动裁剪并保 10 分钟活跃保护窗）；`capabilities/exec-logs/` 按操作目录滚动裁剪，`capabilities/session-resources/` 随会话结束清理。 | [网关中的共享存储](../capabilities/gateway/index.mjs) · [任务状态](../capabilities/platform/tasks.mjs) · [内容寻址文件](../capabilities/filesystem/files.mjs) |
| 单个 Bot | `bots/<id>/.local/state.sqlite`（启用 `auto_vacuum=INCREMENTAL`）保存活跃收件路由、统一核心主对话与可恢复工作对话元数据、纯文本纯追加 `transcript_entries` 及超长裁剪续做状态（按实际报文结构估算 token、整组保留最近完整工具调用与回执、周期强反思检查点与按 `lines` + 终态版本防重复读；图片视觉审阅统一经外挂图板与瞬时旁路 `inspect_visual` 完成）。 | [Bot 存储](../bot/src/storage/store.mjs) · [动作保留裁剪](../bot/src/context/transcript-pruning.mjs) · [旁路审图](../bot/src/runtime/visual-inspector.mjs) |
| 长期知识与记忆 | 成员保留长期岗位与个人经验；各群通过 `memory/rooms/<shortKey>.md` 维护项目活规矩板并与工作引擎通过 `SUMMON_PROJECT_MEMORY_FILE` 共读；参考资料目录化按需直读；本地历史导入完整读取会话原件（取消头尾字节截断与关键词抽样）并显式上报导入失败项。 | [统一记忆内核](../capabilities/memory/store.mjs) · [成员资料目录](../capabilities/bot-management/folders.mjs) · [共享知识库](../capabilities/knowledge/service.mjs) · [本地历史扫描](../capabilities/platform/local-history-scanner.mjs) |
| 用量与推理审计 | `usage.sqlite`（列化 `model_usage` 表 + `auto_vacuum=INCREMENTAL`）记录 Summon 模型调用的用途、模型、归属会话、可得 token 及端到端推理档位审计（`requested_effort`、`policy_effort`、`sent_effort`、`reasoning_status`、`turn_kind`、`prune_stage`），汇总通过原生 SQL `GROUP BY` 聚合。 | [用量账本](../bot/src/agent/usage.mjs) · [模型连接](MODEL_CONNECTIONS.zh-CN.md) |

## 从这里继续读

- 想知道 Summon SuperBot 如何统一统筹团队配人、多目标快读、工作入口边界及专员跨项目复用，读 [SuperBot 体系、内置角色与同伴协作](SUPERBOT.zh-CN.md)。
- 想知道一个 Bot 怎么选模型、怎么派给执行引擎，读[模型路由与执行连接](MODEL_CONNECTIONS.zh-CN.md)。工具清单和各参数的校验定义在[平台契约](../capabilities/platform/contract.mjs)，Bot 在每种会话中可用的工具由[主对话引擎](../bot/src/agent/engine.mjs)选取。
- 想追踪客户端请求，Web 后端负责页面、认证和转发。本机网关承载业务 API 和事件流，客户端使用协议 3。异地访问由中转服务定位已配对的节点，工作仍在所选节点上执行。[Web 与 App 认证](WEB_AUTH.zh-CN.md) · [网关](../capabilities/gateway/index.mjs) · [节点中转](../relay/src/server.mjs)
- 想运行或发布项目，读[运行维护](OPERATIONS.zh-CN.md)和[客户端发行与更新](CLIENT_RELEASES.zh-CN.md)。
- 从切群、草稿和附件导入看[聊天客户端的模块边界](CLIENT_ARCHITECTURE.zh-CN.md)。
