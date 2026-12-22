[English](MODEL_CONNECTIONS.md) | 简体中文

# 模型路由与执行连接

给一个 Bot 配好聊天模型，它就能在群里理解消息、作决定。让它在某个工作区改代码，则需要主对话能发现并派出本机的工作引擎。同一成员可以用一种模型和用户讨论，再让另一种引擎完成制作，结果回到原来的负责人。[模型选择](../bot/src/agent/connections.mjs) · [工作引擎目录](../capabilities/engines/service.mjs)

## 哪个模型负责哪一轮

| 用途 | 在什么时候用 |
| --- | --- |
| `fast_read` | 成员独立快读到来的群消息，判断“多想一次能否改变决定”，输出多目标分发（`main` / `team_management` / `progress` / `research`）与按需升档请求；不再强行锁死在最低思考档。 |
| `conversation` | Bot 在统一核心主对话中理解需求、作决定、调用工具、派工与收口回复；遇到关键判断或成员自主升档时，在同一对话上下文内动态提高推理深度（按模型支持档位夹紧）。 |
| `deep_discuss` | 按需只读深度研究：当确实需要翻阅工程原件或深度对比时，结合是否需要查代码/原件、可用工作区、独立研究价值与油箱余量在增强聊天与硬只读工作引擎间择优（记录明确的选择或降级原因），研究结果回到原主对话，解除每群单人独占限制。 |
| `pi_session` | 独立 Pi 会话处理需要多步而又较轻的后台工作，例如整理几份资料。 |
| `task_observer` | 程序优先的房级任务观察器：常规命令与心跳零模型消化，仅在连续重复报错、终态失败、重型完成、首个可见成果到达或暂存变更时唤醒，不拥有单方面完结用户目标的权力。 |
| `room_dream` | RoomDreamer 在后台整理较早的群消息与项目活规矩，拥有独立的 `roleRouting.room_dream` 选模配置（回退链：`room_dream` → `fast_read` → `conversation` → 默认连接），不再耦合任务观察器。 |

实例的 `roleRouting` 可为不同用途指定连接和模型。对快读、主对话、后台记忆整理和独立 Pi，配置均尊重用户手动指定、模型真实能力与预算。成员发现新问题时可在授权范围内请求提高推理深度（`requestedEffort`），更换或升档沿用原核心对话上下文，不另开工程线。`deepDiscuss` 默认为 `auto`，结合需查原件、工作区、模型能力天梯、`workStyle` 与油箱余量给出明确的 `selection_reason` / `downgrade_reason`（高级设置支持手动指定或关闭）。已经启动的 Pi 会话记录启动时的模型绑定，提供方、协议或地址发生不兼容变化时会报错。[用途解析](../bot/src/agent/connections.mjs) · [深思后端解析](../capabilities/models/deep-resolver.mjs) · [会话绑定](../bot/src/agent/model.mjs) · [任务观察器](../bot/src/runtime/task-observer.mjs)

## 派工作业时选什么

- `exec` 运行一项确定的本机命令或脚本，例如查一个版本号。
- `pi` 启动一个独立、轻量的多步会话，例如综合多份日志后给负责人结论。
- 外部工作引擎全部平等协作（不设全局主引擎），按 ID 选择，例如把涉及多个文件的开发任务交给 `codex`、`agy`、`claude-code`、`grok-build` 或 `opencode`。负责人通过 `open_session` 指定工具与工作区，或续接近期温热会话（`can_continue`），需要纠偏时通过 `send_input` 向在途会话追加指令；若某工具进入配额冷却，收到私密冷却提醒后可选择等待自动恢复，或先 `stop_session` 停掉冷却会话再交棒其他可用工具。引擎可分别配置 `standard`、`deep`、`fast` 三档模型与思考强度。[派工与追加输入](../capabilities/platform/contract.mjs) · [引擎分档](../capabilities/models/routing.mjs#L15)

仓库随附 `agy`、`claude-code`、`codex`、`grok-build` 和 `opencode` 的声明式适配清单（含技能目录、MCP 配置、监听路径与模型探测方式），开机时同步刷新本机客观能力档案（`capabilities-memory.json`）并做高信号本地 CLI 轻感知。用户的工具取向、套餐原则与本机实操避坑统一沉淀在 `host-experience.md`，由 Bot 与所有工作工具共同直读；工作工具亦可直接通过宿主原生搜索桥调用 `web_search` / `x_search`（支持精确指定 `connection`）。[随附适配器](../bundled-engines/) · [本机发现与状态](../capabilities/engines/service.mjs) · [能力档案](../capabilities/engines/capability-profile.mjs)

### 以 OpenCode 为例

同一品牌可以同时出现在模型设置和工作引擎设置里。选择 OpenCode Go 作为聊天连接时，Pi 向模型 API 发送当前对话和工具声明。选择 `open_session` 的 `opencode` 引擎时，宿主按清单启动 `opencode acp`，通过 Agent Client Protocol（ACP）传递工作与进展。聊天连通、CLI 可用和某项任务已完成分别有自己的依据。加一个工作引擎也无需为它另建一个群成员。[聊天连接解析](../bot/src/agent/connections.mjs#L306) · [OpenCode 引擎清单](../bundled-engines/opencode/engine.json) · [ACP 桥](../capabilities/engines/acp-bridge.mjs)

## 配置、用量与额度

实例数据根里的 `config/model-connections.json`（schema 3）保存模型与路由设置，`config/model-credentials.json` 保存托管模型凭据，环境变量与自定义密钥统一加密保存在 `config/vault.enc`（OS 密钥保护，详见[安全与凭据架构](SECURITY_ARCHITECTURE.zh-CN.md)）。群对话使用配置好的连接引用。[模型配置与凭据](../bot/src/agent/connections.mjs) · [设置服务](../capabilities/models/service.mjs)

`usage.sqlite` 按 Summon 自身发起的每次模型请求记录用途、可得用量及端到端推理档位审计字段（`requested_effort`、`policy_effort`、`sent_effort`、`reasoning_status` 区分显式关闭/不支持降档/未报告/报告为零、`turn_kind` 区分工具调用轮与终答轮、`prune_stage`），便于核对策略意图与实际发出档位的真实差异。供应商额度快照保存在 `config/model-usage.json`，支持查询额度的工作引擎通过各自 `quota.mjs` 或本地订阅接口统一刷新，并按真实账号/凭据去重合并为前端与移动端展示的真实油箱（`tanks`）。[模型账本](../bot/src/agent/usage.mjs) · [额度与配置服务](../capabilities/models/service.mjs) · [引擎额度脚本示例](../bundled-engines/agy/quota.mjs)

比较快读的缓存表现时，选同一时段、连接和用途，再看有用量回执的调用数、已知缓存口径的输入量和缓存命中量。只有供应商给出相应计数的请求才进入命中率分母；临时关注点通过独立版本随 `state_diff` 增量更新，避免日常调整重写静态前缀。[汇总口径](../bot/src/agent/usage.mjs)

[群聊加速模式设计提案](INFERENCE_SPEED.zh-CN.md) · [系统总体架构](ARCHITECTURE.zh-CN.md) · [SuperBot 体系与内置角色](SUPERBOT.zh-CN.md) · [其他 Agent 的接入调研](AGENT_CONNECTION_SUPPORT.zh-CN.md)
