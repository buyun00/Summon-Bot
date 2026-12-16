[English](MODEL_CONNECTIONS.md) | 简体中文

# 模型路由与执行连接

给一个 Bot 配好聊天模型，它就能在群里理解消息、作决定。让它在某个工作区改代码，则需要主对话能发现并派出本机的工作引擎。同一成员可以用一种模型和用户讨论，再让另一种引擎完成制作，结果回到原来的负责人。[模型选择](../bot/src/agent/connections.mjs) · [工作引擎目录](../capabilities/engines/service.mjs)

## 哪个模型负责哪一轮

| 用途 | 在什么时候用 |
| --- | --- |
| `fast_read` | 成员快速读到来的群消息，判断保持安静、进常规主对话还是进入自动方案深思轨。 |
| `conversation` | Bot 在群或私聊中理解日常需求、作决定、调用工具、派工与收口回复。 |
| `deep_discuss` | 自动方案深思轨：在群聊进入开放性方案设计、架构权衡或持续深挖讨论时由系统幕后粘性切入独立缓存轨（放开 `max` 思考档），既不破坏常规主脑 KV 缓存，又在聊天连接弱于本地工作引擎或处于代码项目群时自动借道硬只读工作引擎热会话直出结果。 |
| `pi_session` | 独立 Pi 会话处理需要多步而又较轻的后台工作，例如整理几份资料。 |
| `task_observer` | 房级任务专属快读：汇总在途工作与专员暂存提报，消化小状态更新面板，大目标变更升级群主裁决，异常时私下提醒执行者。 |
| `room_dream` | RoomDreamer 在后台整理较早的群消息，沿用任务观察器的选模配置，用量以 `room_dream` 单独记账。 |

实例的 `roleRouting` 可为不同用途指定连接和模型。对快读、主对话和独立 Pi，Bot 可以跟随实例默认、跟随指定连接或使用自己的覆盖项。方案深思轨由 `deepDiscuss` 控制，默认为 `auto` 全自动托管：平台结合模型能力天梯、是否绑定代码仓库、`workStyle` 与实时油箱余量/消耗率自动在「聊天深思轨」与「硬只读工作引擎热会话」之间择优并平滑限高（高级设置支持手动指定或关闭）。任务观察器优先用它的显式配置，其次跟随实例的快读路由，再取活动连接的默认值。已经启动的 Pi 会话记录启动时的模型绑定。绑定的提供方、协议或地址发生不兼容变化时会报错。[用途解析](../bot/src/agent/connections.mjs#L347) · [深思后端解析](../capabilities/models/deep-resolver.mjs) · [会话绑定](../bot/src/agent/model.mjs#L30) · [任务观察器](../bot/src/runtime/task-observer.mjs)

## 派工作业时选什么

- `exec` 运行一项确定的本机命令或脚本，例如查一个版本号。
- `pi` 启动一个独立、轻量的多步会话，例如综合多份日志后给负责人结论。
- 外部工作引擎全部平等协作（不设全局主引擎），按 ID 选择，例如把涉及多个文件的开发任务交给 `codex`、`agy`、`claude-code`、`grok-build` 或 `opencode`。负责人通过 `open_session` 指定工具与工作区，或续接近期温热会话（`can_continue`），需要纠偏时通过 `send_input` 向在途会话追加指令；若某工具进入配额冷却，收到私密冷却提醒后可选择等待自动恢复，或先 `stop_session` 停掉冷却会话再交棒其他可用工具。引擎可分别配置 `standard`、`deep`、`fast` 三档模型与思考强度。[派工与追加输入](../capabilities/platform/contract.mjs) · [引擎分档](../capabilities/models/routing.mjs#L15)

仓库随附 `agy`、`claude-code`、`codex`、`grok-build` 和 `opencode` 的声明式适配清单（含技能目录、MCP 配置、监听路径与模型探测方式），开机时同步刷新本机客观能力档案（`capabilities-memory.json`）并做高信号本地 CLI 轻感知。用户的工具取向、套餐原则与本机实操避坑统一沉淀在 `host-experience.md`，由 Bot 与所有工作工具共同直读；工作工具亦可直接通过宿主原生搜索桥调用 `web_search` / `x_search`（支持精确指定 `connection`）。[随附适配器](../bundled-engines/) · [本机发现与状态](../capabilities/engines/service.mjs) · [能力档案](../capabilities/engines/capability-profile.mjs)

### 以 OpenCode 为例

同一品牌可以同时出现在模型设置和工作引擎设置里。选择 OpenCode Go 作为聊天连接时，Pi 向模型 API 发送当前对话和工具声明。选择 `open_session` 的 `opencode` 引擎时，宿主按清单启动 `opencode acp`，通过 Agent Client Protocol（ACP）传递工作与进展。聊天连通、CLI 可用和某项任务已完成分别有自己的依据。加一个工作引擎也无需为它另建一个群成员。[聊天连接解析](../bot/src/agent/connections.mjs#L49) · [OpenCode 引擎清单](../bundled-engines/opencode/engine.json) · [ACP 桥](../capabilities/engines/acp-bridge.mjs)

## 配置、用量与额度

实例数据根里的 `config/model-connections.json`（schema 3）保存模型与路由设置，`config/model-credentials.json` 保存单独管理的凭据，`config/runtime.env` 可按显式环境变量名提供凭据。群对话使用配置好的连接引用。[模型配置与凭据](../bot/src/agent/connections.mjs) · [设置服务](../capabilities/models/service.mjs)

`usage.sqlite` 按 Summon 自身发起的模型请求记录用途和可得的用量。供应商额度快照保存在 `config/model-usage.json`，支持查询额度的工作引擎通过各自 `quota.mjs` 或本地订阅接口统一刷新，并按真实账号/凭据去重合并为前端与移动端展示的真实油箱（`tanks`）。要回答“这个群用了多少”可看调用记录，“各账号还剩多少”则取决于最近一次全量油箱额度查询。[模型账本](../bot/src/agent/usage.mjs#L43) · [额度与配置服务](../capabilities/models/service.mjs) · [引擎额度脚本示例](../bundled-engines/agy/quota.mjs)

比较快读的缓存表现时，选同一时段、连接和用途，再看有用量回执的调用数、已知缓存口径的输入量和缓存命中量。只有供应商给出相应计数的请求才进入命中率分母。[汇总口径](../bot/src/agent/usage.mjs#L95)

[系统总体架构](ARCHITECTURE.zh-CN.md) · [EggBot 与群成员](EGGBOT.zh-CN.md) · [其他 Agent 的接入调研](AGENT_CONNECTION_SUPPORT.zh-CN.md)
