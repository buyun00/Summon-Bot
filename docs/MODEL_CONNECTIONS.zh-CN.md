[English](MODEL_CONNECTIONS.md) | 简体中文

# 模型路由与执行连接

给一个 Bot 配好聊天模型，它就能在群里理解消息、作决定。让它在某个工作区改代码，则需要主对话能发现并派出本机的工作引擎。同一成员可以用一种模型和用户讨论，再让另一种引擎完成制作，结果回到原来的负责人。[模型选择](../bot/src/agent/connections.mjs) · [工作引擎目录](../capabilities/engines/service.mjs)

## 哪个模型负责哪一轮

| 用途 | 在什么时候用 |
| --- | --- |
| `fast_read` | 成员独立判断新消息要送到哪些对话，是否需要提高推理深度。 |
| `conversation` | 主对话理解需求、作决定、调用工具和回复，在模型可用档位内调整思考深度。 |
| `deep_discuss` | 需要查原件或深入对比时，结合工作区、模型能力和额度选择增强聊天或只读引擎研究。 |
| `pi_session` | 独立处理多步工作，例如综合多份日志。 |
| `task_observer` | 判断有实质变化的执行进展，例行心跳由程序记账。 |
| `room_dream` | 后台整理群记录。依次考虑专用路由、快读、主对话和默认连接。 |
| `pulse_glance` | 判断一件后台事项值得唤醒、推迟还是结束。优先借用快读模型，其次考虑任务观察模型。 |
| `reflection` | 对具体问题、空闲选题或续接调查做独立判断。结合已有证据、反例和预算决定下一步。 |

用途说明一次请求在做什么。同一个模型可以承担多个用途，用量账本仍按实际用途区分。[后台快读](../bot/src/runtime/pulse-glance.mjs) · [反思选模](../bot/src/runtime/reflection-runtime.mjs)

实例的 `roleRouting` 可为不同用途指定连接和模型。对快读、主对话、后台记忆整理和独立 Pi，配置均尊重用户手动指定、模型真实能力与预算。成员发现新问题时可在授权范围内请求提高推理深度（`requestedEffort`），更换或升档沿用原核心对话上下文，不另开工程线。`deepDiscuss` 默认为 `auto`，结合需查原件、工作区、模型能力天梯、`workStyle` 与油箱余量给出明确的 `selection_reason` / `downgrade_reason`（高级设置支持手动指定或关闭）。已经启动的 Pi 会话记录启动时的模型绑定，提供方、协议或地址发生不兼容变化时会报错。[用途解析](../bot/src/agent/connections.mjs) · [深思后端解析](../capabilities/models/deep-resolver.mjs) · [会话绑定](../bot/src/agent/model.mjs) · [任务观察器](../bot/src/runtime/task-observer.mjs)

## 派工作业时选什么

- `exec` 运行一项确定的本机命令或脚本，例如查一个版本号。
- `pi` 启动一个独立、轻量的多步会话，例如综合多份日志后给负责人结论。
- 外部工作引擎全部平等协作（不设全局主引擎），按 ID 选择，例如把涉及多个文件的开发任务交给 `codex`、`agy`、`claude-code`、`grok-build` 或 `opencode`。负责人通过 `open_session` 指定工具与工作区，或续接近期温热会话（`can_continue`），需要纠偏时通过 `send_input` 向在途会话追加指令；若某工具进入配额冷却，收到私密冷却提醒后可选择等待自动恢复，或先 `stop_session` 停掉冷却会话再交棒其他可用工具。引擎可分别配置 `standard`、`deep`、`fast` 三档模型与思考强度。[派工与追加输入](../capabilities/platform/contract.mjs) · [引擎分档](../capabilities/models/routing.mjs)

仓库随附 `agy`、`claude-code`、`codex`、`grok-build` 和 `opencode` 的声明式适配清单（含技能目录、MCP 配置、监听路径与模型探测方式），开机时同步刷新本机客观能力档案（`capabilities-memory.json`）并做高信号本地 CLI 轻感知。用户的工具取向、套餐原则与本机实操避坑统一沉淀在 `host-experience.md`，由 Bot 与所有工作工具共同直读；工作工具亦可直接通过宿主原生搜索桥调用 `web_search` / `x_search`（支持精确指定 `connection`）。[随附适配器](../bundled-engines/) · [本机发现与状态](../capabilities/engines/service.mjs) · [能力档案](../capabilities/engines/capability-profile.mjs)

聊天登录、引擎安装和任务完成分别有自己的依据。以 OpenCode 为例，排查顺序见[聊天连接与工作引擎怎么选](AGENT_CONNECTION_SUPPORT.zh-CN.md)。

## 配置、用量与额度

实例数据根里的 `config/model-connections.json`（schema 3）保存模型与路由设置，`config/model-credentials.json` 保存托管模型凭据，环境变量与自定义密钥统一加密保存在 `config/vault.enc`（OS 密钥保护，详见[安全与凭据架构](SECURITY_ARCHITECTURE.zh-CN.md)）。群对话使用配置好的连接引用。[模型配置与凭据](../bot/src/agent/connections.mjs) · [设置服务](../capabilities/models/service.mjs)

`usage.sqlite` 按 Summon 自身发起的每次模型请求记录用途、可得用量及端到端推理档位审计字段（`requested_effort`、`policy_effort`、`sent_effort`、`reasoning_status` 区分显式关闭/不支持降档/未报告/报告为零、`turn_kind` 区分工具调用轮与终答轮、`prune_stage`），便于核对策略意图与实际发出档位的真实差异。供应商额度快照保存在 `config/model-usage.json`，支持查询额度的工作引擎通过各自 `quota.mjs` 或本地订阅接口统一刷新，并按真实账号/凭据去重合并为前端与移动端展示的真实油箱（`tanks`）。[模型账本](../bot/src/agent/usage.mjs) · [额度与配置服务](../capabilities/models/service.mjs) · [引擎额度脚本示例](../bundled-engines/agy/quota.mjs)

比较快读的缓存表现时，选同一时段、连接和用途，再看有用量回执的调用数、已知缓存口径的输入量和缓存命中量。只有供应商给出相应计数的请求才进入命中率分母；临时关注点通过独立版本随 `state_diff` 增量更新，避免日常调整重写静态前缀。[汇总口径](../bot/src/agent/usage.mjs)

[加速范围与回执](INFERENCE_SPEED.zh-CN.md) · [联网搜索与证据](WEB_SEARCH.zh-CN.md) · [系统架构](ARCHITECTURE.zh-CN.md) · [成员分工](SUPERBOT.zh-CN.md)
