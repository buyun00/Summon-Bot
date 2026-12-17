[English](ARCHITECTURE.md) | 简体中文

# 系统总体架构

Summon Bot 把长期协作放在群里。一个成员可以在群里接下“把这份战报导出成 HTML”，交给本机工作引擎制作，期间继续听取用户补充的要求。群保存共同说过的话，Bot 持有长期职责和资料，工作会话记录一次执行的输入、进展和结果。Windows 和 macOS 桌面端内嵌本机运行时，普通网页、SwiftUI iOS 和 Compose Android 访问所选实例。[桌面宿主](../desktop-tauri/) · [Web 入口](../web/backend/server.mjs) · [网关与运行时装配](../capabilities/gateway/index.mjs)

## 一条群消息怎样变成工作

| 环节 | 以导出战报为例 | 实现入口 |
| --- | --- | --- |
| 收到请求 | 客户端用 `clientId` 发送消息。断线重试时，群服务按房间、发送者和这个 ID 查找已写入的消息，可以返回原回执。 | [ChatroomService.send](../capabilities/chatroom/service.mjs#L306-L341) |
| 决定谁接 | 收到消息的成员各自独立快读（取消群主优先等待），围绕“多想一次能否改变决定”输出多目标分发列表（`main` / `team_management` / `progress` / `research` × `record` / `wake` / `hint` / `interrupt`），并在需要时登记独立升档（`elevated_effort`）。 | [快读路由](../bot/src/runtime/fast-read.mjs) · [判读与多目标](../bot/src/runtime/fast-read-decision.mjs) |
| 开工 | 接手的成员在工作入口经过统一边界检查（目标版本 `goal_revision`、`stop_epoch`、用户授权范围及未决/争议大范围提议约束）后，通过 `open_session` 启动后台工作，同时区分引发消息与目标原始用户消息，并向执行端注入三层交接信息与首个反馈点。 | [派工契约](../capabilities/platform/contract-work.mjs) · [会话与边界检查](../capabilities/platform/session-preparation.mjs) · [提议与异议](../capabilities/platform/cognition-decisions.mjs) |
| 交付 | 常规命令与心跳由程序记账消化，不连环唤醒模型；关键失败、里程碑或首个可见成果关联产物版本回到关注成员。若目标范围变化或续接原生会话，`send_input` 与引擎启动会自动向原会话显式送达变更摘要、原话引用、生效约束与已撤销做法。 | [执行回执](../capabilities/platform/execution-receipts.mjs) · [追加输入同步](../capabilities/platform/execution-input.mjs) · [引擎续接装配](../capabilities/services/exec-launch.mjs) |

如果用户在制作中补一句“导出时再加一列”，快读会按职责把变更送达相关主对话或工作对话，接手成员通过 `send_input` 把最新 `goal_revision` 变更明细与原话引用送回原会话；纯粹的“？”催进度不会覆盖原始目标。[快读结果](../bot/src/runtime/fast-read-decision.mjs) · [原话溯源](../capabilities/platform/cognition-origin.mjs) · [运行中输入](../capabilities/platform/contract-work.mjs)

### 为什么“我来查”之后还要继续运行

短答发完后再让模型判断是否结束，会多用一轮推理。曾考虑在一轮只调用 `send` 时自动收尾，但真实对话里出现过先说“我来查”、下一轮才打开工作会话的顺序。发送成功能证明用户收到一句话，接下来是否还有工具要用，得由这一轮的负责人表达。

现在发言或派工时可以显式请求 `end_turn`。运行时还会检查有没有新输入、工具是否报错、发出的消息是否已写入消息库（含消息 ID），以及本轮派工是否受理。结束当前回合后，后台工作仍有自己的完成回执。[参数定义](../capabilities/platform/contract-rooms.mjs#L131) · [收尾条件](../bot/src/agent/turn-results.mjs#L117-L142)

### 两个成员能否同时调查

群活动序号曾把并行开工也视为冲突，先启动的工作可能挡住另一个成员的只读调查。现在快读根据职责和在途会话判断是否重复介入。建 Bot、建群和修改成员仍检查并发结构变化。普通 `open_session` 可以并行启动，内核不再对工作区加整仓写锁；跨端或共文件协作由编排层划清边界，并由 Task Observer 监控异常冲突。[群活动检查](../capabilities/platform/room-activity.mjs#L143-L176) · [任务观察轨](../bot/src/runtime/task-observer.mjs)

### 统一核心主对话、工作对话与按需深度研究

每个成员在每个群只保留**一条核心主对话**作为对外公开表达、解释意图和决定方向的唯一身份，不再把常规聊与深聊裂成两个互相抢活的公开会话；高难度判断在原核心主对话内通过 `elevated_deep` / `requested_effort` 动态升档，且解除“每群同一时间仅一人可深思”的独占限制。与此同时，统筹成员（Summon）与相关专员可按具体事项（`matter_key`）并行打开可恢复的内部**工作对话**（`team_management` 团队配人、`progress` 进度核对、`research` 深度调研），让查进度、邀请成员和深度讨论互不阻塞：

- **群状态摘要（单一事实投影）**：每次上下文组装直接从群成员、目标、在途会话、提议与异议、未决问题、交付版本、临时关注点及更新阻塞记录生成紧凑可恢复的 `room_state_summary`，无需成员之间反复长文复述状态。[群状态摘要](../capabilities/platform/room-state-summary.mjs) · [统一分发](../bot/src/runtime/dispatch.mjs)
- **按需只读研究助手**：需要查源码或深度对比时，平台结合是否需读工程原件、可用工作区、研究价值与配额在增强推理与硬只读工作引擎之间择优（记录明确的选择/降级原因），研究结论交回原核心主对话，不再单独对外作承诺或另起竞争工程线。[深思后端解析](../capabilities/models/deep-resolver.mjs) · [成员级深思状态](../bot/src/runtime/deep-track-state.mjs) · [只读引擎研究](../bot/src/runtime/deep-engine-runner.mjs)

### 任务面板、程序优先记账与执行入口边界

群任务统一采用**顶层并行目标 + 宏观阶段路线图**，阶段更新默认按 `id` 增量合并。`TaskObserver` 实行**程序优先记账**：普通命令、心跳与正常工具进度直接更新任务活动时间与计数而不触发模型；仅在连续重复报错、终态失败、重型完成、首个反馈点/产物到达或暂存变更时唤醒观察模型，且移除观察器单方面结案（`complete_solo_task`）权力，后台 `RoomDreamer` 也已与任务监督器解耦为独立选模。[任务状态机](../capabilities/platform/tasks.mjs) · [程序优先观察轨](../bot/src/runtime/task-observer.mjs)

为防止 AI 在需求只说清一小部分时就大面积施工，平台在 `open_session`、`send_input` 及直写附属代码工作区共享同一条**工作入口边界检查**：重大 AI 补出选择先以 `proposal` 记录落盘并公开到群里；在收到独立同伴反馈、小样证据或用户明确取舍之前，同一轮次、换其他 Bot 或向既有 ADE 追加大单均被暂缓，而只读调研（`access:"read"`）与局部小样（`sample_scope:true`）可并行推进；任何专员均可直接对在途目标挂出独立异议（`object_decision`），且完成交付与用户采纳分开记账，版本被否决时自动重开受影响选择。[提议与边界检查](../capabilities/platform/cognition-decisions.mjs) · [任务更新与重开](../capabilities/platform/task-update.mjs)

### 双工作区模型（群默认工作区 × 附属项目工作区）

每个群都自动拥有独立的**群默认工作区**（`ws-room-<roomId>`，位于 `<SUMMON_DATA_ROOT>/workspace/rooms/<roomId>/`，预置 `docs/`、`refs/`、`artifacts/`），用于沉淀本群的 Summon 协作文档、调研资料、参考图、截图录屏与临时产出；同时普通群聊可按需挂载 0 至多个外部**附属项目工作区**（`attached_workspaces`），专门承载干净的项目源码与工程资产，避免 Summon 文件污染代码仓。群默认工作区 `docs/` 下的现成文档会自动生成路径与标题薄索引（`room_workspace_docs`），按需直读无需手工在记忆里补指针，且 `save_file` 支持在工作区之间直接拷贝。启动 `pi`、`exec` 或外部工作引擎会话时，两类工作区同时挂载并向引擎开放（注入 `SUMMON_ROOM_WORKSPACE`、`SUMMON_CODE_WORKSPACE`、`SUMMON_ATTACHED_WORKSPACES`、`SUMMON_MOUNTED_WORKSPACES`、`docs/` 文档清单，并为支持目录沙箱的引擎自动追加授权目录）；未显式传 `workspace` 时，有附属工作区默认以主附属工作区为 `cwd`，否则以群默认工作区为 `cwd`。[工作区与权限](../capabilities/platform/project-workspaces.mjs) · [会话准备](../capabilities/platform/session-preparation.mjs) · [引擎启动装配](../capabilities/services/exec-launch.mjs)

### 三层作用域记忆与统一写入内核

记忆系统采用**三层作用域（全局层 / 项目群活体层 / 专员个体层）× 单一写入内核**设计，并通过一等工具 `record_memory`（`[topic]` 主题槽位原地覆写、超长 400 拒收禁静默截断、原子重命名与 `mtime` 并发保护）收口所有活体记忆写入：

- **全局层（Host Global，仅 Summon / 群主 / `RoomDreamer` / 用户可写）**：`host-profile.md` 保存跨项目用户画像、红线与通知上浮偏好；`host-experience.md` 保存跨项目工具/资源取向与宿主机通用避坑（阻断单次临时失败/拒答直接升级为永久红线）；`capabilities-memory.json` 仅存客观工作引擎与可执行本机 CLI；`knowledge/` 根目录只存跨项目长青文档；直连搜索优先级与禁用清单由 `model-connections.json` 的结构化 `searchRouting` 控制。
- **项目 / 群活体层（Room Scope，同群成员与工作引擎共读）**：每个群绑定一份 `memory/rooms/<shortKey>.md` 项目活规矩板（8 位短键或内置群名，上下文与回执绝不暴露 36 位长 UUID），由 `record_memory`（默认 `scope:"room"`）或 `RoomDreamer` 的 `project_memory_ops` 维护，并在启动工作引擎时自动通过 `SUMMON_PROJECT_MEMORY_FILE` 挂载；`room-public-history` 维持四区独立配额与保底，防止单区挤爆；单项目大型专题文档归档在 `knowledge/projects/<slug>/`（显式关联项目直出，群名相似仅作候选），且交付结果与被否决版本及原因自动绑定回查。
- **专员个体层与临时关注点（Bot Private + Scoped Focus）**：`bots/<id>/skills/` 保存稳定岗位手册，跨项目复用专员时自动隔离旧项目专属路径与单仓约束；`.local/memory/` 按 `updated_at` 静态择优注入极薄目录清单；按群与事项设置的临时关注点（`set_temporary_focus`）和专员自登记关注项（`register_watch`）通过独立版本号随 `state_diff` 下发并随事项结束清除，不破坏固定前缀缓存。[统一记忆内核](../capabilities/memory/store.mjs) · [RoomDreamer](../bot/src/runtime/room-dreamer.mjs) · [上下文拼装](../bot/src/context/prompt-context.mjs)

## 状态由谁保存

| 范围 | 保存什么 | 实现入口 |
| --- | --- | --- |
| 群与平台 | `capabilities/chatroom/state.sqlite`（启用 `auto_vacuum=INCREMENTAL`）保存群、成员关系、消息，以及精简的平台调用、任务、会话与待办队列（投递与等待按 ID 引用、结算即出队）；二进制及大文本文件按 SHA-256 内容寻址去重落盘至 `capabilities/chatroom/file-blobs/`；增量同步缓存（`IncrementalSync`）与并发配额租约（`HostResources`）仅驻留进程内存；`capabilities/exec-logs/` 按容量与时间上限滚动裁剪，终态临时副本 `capabilities/session-resources/` 随会话结束清理。 | [网关中的共享存储](../capabilities/gateway/index.mjs#L232) · [任务状态](../capabilities/platform/tasks.mjs) · [内容寻址文件](../capabilities/filesystem/files.mjs) |
| 单个 Bot | `bots/<id>/.local/state.sqlite`（启用 `auto_vacuum=INCREMENTAL`）保存活跃收件路由、统一核心主对话与可恢复工作对话元数据、在途 Run 的按步追加 `transcript_entries` 及超长裁剪续做状态（按实际报文结构估算 token、整组保留最近完整工具调用与回执、读图事实与重载状态分离、防重复读/发/派工）。 | [Bot 存储](../bot/src/storage/store.mjs) · [动作保留裁剪](../bot/src/context/room-history.mjs) · [读图事实保护](../bot/src/agent/model-images.mjs) |
| 长期知识与记忆 | 成员保留长期岗位与个人经验，跨群复用时隔离旧项目路径；各群通过 `memory/rooms/<shortKey>.md` 维护项目活规矩板并与工作引擎通过 `SUMMON_PROJECT_MEMORY_FILE` 共读；本地历史导入支持双向问答、大文件头尾有界读取与增量索引。 | [统一记忆内核](../capabilities/memory/store.mjs) · [成员资料目录](../capabilities/bot-management/folders.mjs) · [共享知识库](../capabilities/knowledge/service.mjs) · [本地历史扫描](../capabilities/platform/local-history-scanner.mjs) |
| 用量与推理审计 | `usage.sqlite`（列化 `model_usage` 表 + `auto_vacuum=INCREMENTAL`）记录 Summon 模型调用的用途、模型、归属会话、可得 token 及端到端推理档位审计（`requested_effort`、`policy_effort`、`sent_effort`、`reasoning_status`、`turn_kind`、`prune_stage`），汇总通过原生 SQL `GROUP BY` 聚合。 | [用量账本](../bot/src/agent/usage.mjs) · [模型连接](MODEL_CONNECTIONS.zh-CN.md) |

## 从这里继续读

- 想知道 Summon SuperBot 如何统一统筹团队配人、多目标快读、工作入口边界及专员跨项目复用，读 [SuperBot 体系、内置角色与同伴协作](SUPERBOT.zh-CN.md)。
- 想知道一个 Bot 怎么选模型、怎么派给执行引擎，读[模型路由与执行连接](MODEL_CONNECTIONS.zh-CN.md)。工具清单和各参数的校验定义在[平台契约](../capabilities/platform/contract.mjs#L9)，Bot 在每种会话中可用的工具由[主对话引擎](../bot/src/agent/engine.mjs)选取。
- 想追踪客户端请求，Web 后端负责页面、认证和转发。本机网关承载业务 API 和事件流，客户端使用协议 3。异地访问由中转服务定位已配对的节点，工作仍在所选节点上执行。[Web 与 App 认证](WEB_AUTH.zh-CN.md) · [网关](../capabilities/gateway/index.mjs) · [节点中转](../relay/src/server.mjs)
- 想运行或发布项目，读[运行维护](OPERATIONS.zh-CN.md)和[客户端发行与更新](CLIENT_RELEASES.zh-CN.md)。
- 想看模块拆分边界与演进蓝图，读[模块拆分蓝图](MONOLITH_SPLIT_BLUEPRINT.zh-CN.md)。
