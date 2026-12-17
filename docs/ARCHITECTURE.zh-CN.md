[English](ARCHITECTURE.md) | 简体中文

# 系统总体架构

Summon Bot 把长期协作放在群里。一个成员可以在群里接下“把这份战报导出成 HTML”，交给本机工作引擎制作，期间继续听取用户补充的要求。群保存共同说过的话，Bot 持有长期职责和资料，工作会话记录一次执行的输入、进展和结果。Windows 和 macOS 桌面端内嵌本机运行时，普通网页、SwiftUI iOS 和 Compose Android 访问所选实例。[桌面宿主](../desktop-tauri/) · [Web 入口](../web/backend/server.mjs) · [网关与运行时装配](../capabilities/gateway/index.mjs)

## 一条群消息怎样变成工作

| 环节 | 以导出战报为例 | 实现入口 |
| --- | --- | --- |
| 收到请求 | 客户端用 `clientId` 发送消息。断线重试时，群服务按房间、发送者和这个 ID 查找已写入的消息，可以返回原回执。 | [ChatroomService.send](../capabilities/chatroom/service.mjs#L306-L341) |
| 决定谁接 | 收到消息的成员各自快读，结合职责、点名和群内在途工作选择 `quiet` 或 `main`。转入主对话的成员可以给原消息标记“收到”。 | [快读路由](../bot/src/runtime/fast-read.mjs) · [主对话接手](../bot/src/runtime/run-job.mjs#L137-L146) |
| 开工 | 接手的成员可通过 `open_session` 启动后台工作。平台保存来源群、原消息、派工对话以及关联任务，用户在群里可以继续补充导出要求。 | [派工契约](../capabilities/platform/contract-work.mjs#L136) · [会话与来源记录](../capabilities/platform/session-preparation.mjs#L127-L155) |
| 交付 | 执行结果沿等待记录回到派工方。负责成员核对结果，通过 `send` 向群里交付。后台进度、模型写下的总结和用户实际收到的消息各有各的记录。 | [调用与回执](../capabilities/platform/calls.mjs) · [主对话引擎](../bot/src/agent/engine.mjs) |

如果用户在制作中补一句“导出时再加一列”，现行快读仍对消息作 `quiet` 或 `main` 判断。需要改变在途工作时，接手的主对话用 `send_input` 向引擎支持的输入目标追加要求。[快读结果](../bot/src/runtime/fast-read-decision.mjs#L161-L173) · [运行中输入](../capabilities/platform/contract-work.mjs#L177)

### 为什么“我来查”之后还要继续运行

短答发完后再让模型判断是否结束，会多用一轮推理。曾考虑在一轮只调用 `send` 时自动收尾，但真实对话里出现过先说“我来查”、下一轮才打开工作会话的顺序。发送成功能证明用户收到一句话，接下来是否还有工具要用，得由这一轮的负责人表达。

现在发言或派工时可以显式请求 `end_turn`。运行时还会检查有没有新输入、工具是否报错、发出的消息是否已写入消息库（含消息 ID），以及本轮派工是否受理。结束当前回合后，后台工作仍有自己的完成回执。[参数定义](../capabilities/platform/contract-rooms.mjs#L131) · [收尾条件](../bot/src/agent/turn-results.mjs#L117-L142)

### 两个成员能否同时调查

群活动序号曾把并行开工也视为冲突，先启动的工作可能挡住另一个成员的只读调查。现在快读根据职责和在途会话判断是否重复介入。建 Bot、建群和修改成员仍检查并发结构变化。普通 `open_session` 可以并行启动，内核不再对工作区加整仓写锁；跨端或共文件协作由编排层划清边界，并由 Task Observer 监控异常冲突。[群活动检查](../capabilities/platform/room-activity.mjs#L143-L176) · [任务观察轨](../bot/src/runtime/task-observer.mjs)

### 自动幕后双轨方案深思（零手动开关、不炸 KV 缓存）

日常群聊中，主对话（`conversation`）保持稳定中轻模型与思考档，确保前缀 KV 缓存不因频繁变挡而失效；当 `fast_read` 识别到开放性方案设计、架构权衡或持续追问时，系统自动开启本房**粘性深思窗口（20 分钟静默或拍板转入执行自动回落）**，在幕后切到独立深思轨：

- **聊天连接已具顶配且为纯讨论群**：沿同一群公共历史 `publicRoom` 在独立 `track:"deep"` 会话上直跑顶配深思模型（放开 `max` 思考档并附带 20s 思考心跳防误报静默）。
- **工作引擎明显更强或绑定了代码仓库的项目群**：自动复用硬只读（`sandbox:"read-only"` / `plan` 模式）工作引擎热会话，首轮注入摘要与近期群历史，后续追问仅通过 `send_input(kind:"next")` 增量喂新消息吃满引擎缓存，思考与翻源码进度实时映射到顶部状态栏，结果经防刷屏分层（精炼结论+待拍板点在前台 `text`，完整长方案默认折叠在 `details`）直接以该 Bot 身份发出，零弱脑转述损耗；异常时无缝回退聊天轨。[深思后端解析](../capabilities/models/deep-resolver.mjs) · [房级粘性状态](../bot/src/runtime/deep-track-state.mjs) · [引擎深思直出](../bot/src/runtime/deep-engine-runner.mjs)

### 任务面板与房级 TaskObserver 快读

群任务统一采用**顶层并行目标 + 宏观阶段路线图**，不再维护多层 `parent_id` 子任务树，阶段更新默认按 `id` 增量合并以防误删前后阶段。非群主专员调用 `update_task` 时，变更进入本房**任务暂存池**，由一房一轨的 `TaskObserver`（群主的任务专属快读）统一分流：小进展（`live_summary`、里程碑、单调前进的阶段推进）直接更新面板而不唤醒群主；新建/改写目标、阶段拍板与统一收官则通过 `task.escalation` 升级给群主裁决。待答确认卡（`open_prompts`）与任务生命周期彻底解耦，网页、Tauri 桌面端、SwiftUI iOS 与 Compose Android 共享同一份 `work_state` 与垂直路线图面板，当前阶段下缩进直显重型活会话的 `work_summary`、耗时与日志入口。[任务状态机](../capabilities/platform/tasks.mjs) · [房级观察轨](../bot/src/runtime/task-observer.mjs)

### 双工作区模型（群默认工作区 × 附属项目工作区）

每个群都自动拥有独立的**群默认工作区**（`ws-room-<roomId>`，位于 `<SUMMON_DATA_ROOT>/workspace/rooms/<roomId>/`，预置 `docs/`、`refs/`、`artifacts/`），用于沉淀本群的 Summon 协作文档、调研资料、参考图、截图录屏与临时产出；同时普通群聊可按需挂载 0 至多个外部**附属项目工作区**（`attached_workspaces`），专门承载干净的项目源码与工程资产，避免 Summon 文件污染代码仓。群默认工作区 `docs/` 下的现成文档会自动生成路径与标题薄索引（`room_workspace_docs`），按需直读无需手工在记忆里补指针，且 `save_file` 支持在工作区之间直接拷贝。启动 `pi`、`exec` 或外部工作引擎会话时，两类工作区同时挂载并向引擎开放（注入 `SUMMON_ROOM_WORKSPACE`、`SUMMON_CODE_WORKSPACE`、`SUMMON_ATTACHED_WORKSPACES`、`SUMMON_MOUNTED_WORKSPACES`、`docs/` 文档清单，并为支持目录沙箱的引擎自动追加授权目录）；未显式传 `workspace` 时，有附属工作区默认以主附属工作区为 `cwd`，否则以群默认工作区为 `cwd`。[工作区与权限](../capabilities/platform/project-workspaces.mjs) · [会话准备](../capabilities/platform/session-preparation.mjs) · [引擎启动装配](../capabilities/services/exec-launch.mjs)

### 三层作用域记忆与统一写入内核

记忆系统采用**三层作用域（全局层 / 项目群活体层 / 专员个体层）× 单一写入内核**设计，并通过一等工具 `record_memory`（`[topic]` 主题槽位原地覆写、超长 400 拒收禁静默截断、原子重命名与 `mtime` 并发保护）收口所有活体记忆写入：

- **全局层（Host Global，仅群主 / EggBot / `RoomDreamer` / 用户可写）**：`host-profile.md` 保存跨项目用户画像、红线与通知上浮偏好；`host-experience.md` 保存跨项目工具/资源取向与宿主机通用避坑；`capabilities-memory.json` 仅存客观工作引擎与可执行本机 CLI；`knowledge/` 根目录只存跨项目长青文档；直连搜索优先级与禁用清单由 `model-connections.json` 的结构化 `searchRouting` 控制。
- **项目 / 群活体层（Room Scope，同群成员与工作引擎共读）**：每个群绑定一份 `memory/rooms/<shortKey>.md` 项目活规矩板（8 位短键或内置群名，上下文与回执绝不暴露 36 位长 UUID），由 `record_memory`（默认 `scope:"room"`）或 `RoomDreamer` 的 `project_memory_ops` 维护，并在启动工作引擎时自动通过 `SUMMON_PROJECT_MEMORY_FILE` 挂载；`room-public-history` 维持四区独立配额与保底，防止单区挤爆；单项目大型专题文档归档在 `knowledge/projects/<slug>/`。
- **专员个体层（Bot Private）**：`bots/<id>/skills/` 保存稳定岗位手册；`.local/memory/` 按 `updated_at` 静态择优注入极薄目录清单，避免长程对话倾倒过程流水账并保护前缀 KV 缓存。[统一记忆内核](../capabilities/memory/store.mjs) · [RoomDreamer](../bot/src/runtime/room-dreamer.mjs) · [上下文拼装](../bot/src/context/prompt-context.mjs)

## 状态由谁保存

| 范围 | 保存什么 | 实现入口 |
| --- | --- | --- |
| 群与平台 | `capabilities/chatroom/state.sqlite`（启用 `auto_vacuum=INCREMENTAL`）保存群、成员关系、消息，以及精简的平台调用、任务、会话与待办队列（投递与等待按 ID 引用、结算即出队）；二进制及大文本文件按 SHA-256 内容寻址去重落盘至 `capabilities/chatroom/file-blobs/`；增量同步缓存（`IncrementalSync`）与并发配额租约（`HostResources`）仅驻留进程内存；`capabilities/exec-logs/` 按容量与时间上限滚动裁剪，终态临时副本 `capabilities/session-resources/` 随会话结束清理。 | [网关中的共享存储](../capabilities/gateway/index.mjs#L232) · [任务状态](../capabilities/platform/tasks.mjs) · [内容寻址文件](../capabilities/filesystem/files.mjs) |
| 单个 Bot | `bots/<id>/.local/state.sqlite`（启用 `auto_vacuum=INCREMENTAL`）仅保存活跃收件路由、对话/运行元数据与在途 Run 的按步追加 `transcript_entries`（事件与工具结果在同进程内按引用回查平台单真值，Run 终结后释放过期草稿与已结算路由）。 | [Bot 存储](../bot/src/storage/store.mjs) · [Bot 收件箱](../bot/src/storage/inbox.mjs) · [群历史](../bot/src/context/room-history.mjs) |
| 长期知识与记忆 | 成员有自己的资料和技能；各群通过 `memory/rooms/<shortKey>.md` 维护项目活规矩板并与工作引擎通过 `SUMMON_PROJECT_MEMORY_FILE` 共读；全局层由 `host-profile.md`、`host-experience.md` 与跨项目长青 `knowledge/` 构成；整理群历史时保留近期原文并以四区配额保底。 | [统一记忆内核](../capabilities/memory/store.mjs) · [成员资料目录](../capabilities/bot-management/folders.mjs) · [共享知识库](../capabilities/knowledge/service.mjs) · [RoomDreamer](../bot/src/runtime/room-dreamer.mjs) |
| 用量 | `usage.sqlite`（列化 `model_usage` 表 + `auto_vacuum=INCREMENTAL`）记录 Summon 自身模型调用的用途、模型、归属会话及可得的 token 数据，汇总统计通过原生 SQL `GROUP BY` 聚合。供应商的剩余额度来自单独的查询。 | [用量账本](../bot/src/agent/usage.mjs#L56) · [模型连接](MODEL_CONNECTIONS.zh-CN.md) |

## 从这里继续读

- 想知道群里原先没人负责时会发生什么，读 [EggBot 与内置角色](EGGBOT.zh-CN.md)。其中列出了同一条需求在三种人员配置下的预期行为与一次实跑反例。
- 想知道一个 Bot 怎么选模型、怎么派给执行引擎，读[模型路由与执行连接](MODEL_CONNECTIONS.zh-CN.md)。工具清单和各参数的校验定义在[平台契约](../capabilities/platform/contract.mjs#L9)，Bot 在每种会话中可用的工具由[主对话引擎](../bot/src/agent/engine.mjs)选取。
- 想追踪客户端请求，Web 后端负责页面、认证和转发。本机网关承载业务 API 和事件流，客户端使用协议 3。异地访问由中转服务定位已配对的节点，工作仍在所选节点上执行。[Web 与 App 认证](WEB_AUTH.zh-CN.md) · [网关](../capabilities/gateway/index.mjs) · [节点中转](../relay/src/server.mjs)
- 想运行或发布项目，读[运行维护](OPERATIONS.zh-CN.md)和[客户端发行与更新](CLIENT_RELEASES.zh-CN.md)。
- 想看模块拆分边界与演进蓝图，读[模块拆分蓝图](MONOLITH_SPLIT_BLUEPRINT.zh-CN.md)。
