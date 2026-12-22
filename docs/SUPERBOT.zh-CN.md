[English](SUPERBOT.md) | 简体中文

# SuperBot 体系、内置角色与同伴协作

**群里共同想清楚做什么，同一条工程主线把它做完，群里的同伴始终有机会纠偏。**

用户可以只抛一个模糊感觉，Summon 会结合历史、专业判断、独立创意与最小样本把它发展成值得做的方案；用户也可以直接交办明确需求，让对口专员立刻推进。在早期版本中，日常对话、团队配人（独立 EggBot）与深度讨论曾分散在不同成员或竞争轨道里；现行架构将统筹与团队管理统一收口到正在与用户交谈的 **Summon（SuperBot，`group-lead`）**，同时赋予每位专职 Bot 独立判断、独立关注与直接纠偏权，告别“多头群主”与“赛博传话筒”。

## 1. 四项核心架构决定

| 决定 | 用户感受到的变化 |
| --- | --- |
| **Summon 承担 SuperBot 职责，退役独立 EggBot** | 你正在与之讨论方案的同一个 Summon 直接负责组织讨论与团队管理，新群不再注入第二个统筹成员，后台也不会另行拍板。 |
| **每名成员每群保留一条核心主对话 + 按需并行工作对话** | 交流、理解意图、提出方案与决策方向留在唯一的核心主对话内；团队配人（`team_management`）、进度维护（`progress`）与深度研究（`research`）分别使用可恢复的内部工作对话并行处理，互不阻塞。 |
| **各 Bot 独立判断，Fast Read 按多目标分发** | 取消群主优先等待。专员可以直接回答用户、独立探索并质疑 Summon；程序先消化常规进度与心跳，只把真正需要判断的变化送达相关成员。 |
| **每项耦合工程交给一条连续 ADE 主线** | 重大选择先放进群里经同伴或小样检验，再扩大施工；需求变更与纠偏带着版本增量回到原工作引擎（ADE）会话，执行细节交给工作引擎。 |

> 这里的 **ADE** 指 Codex、Claude Code、Antigravity、Grok Build、OpenCode 等能持续操作工程的外部工作引擎。“10% → 100%”描述用户初步表达与可执行理解之间的距离——系统不给需求打分，也不强制固定讨论轮数。

---

## 2. 内置角色、专员全权管理与 EggBot 退役

### 2.1 群里的成员从哪里来

| 内置角色 | 谁承担 | 职责与权限边界 |
| --- | --- | --- |
| `group-lead` | 常驻主控 **Summon（SuperBot）** | 与用户直接沟通、区分讨论（`inquiry`）与执行授权（`execute`）、统筹多目标与交付；在独立的 `team_management` 工作对话中查团队目录、跨群复用已有专员或建立长期岗位，有权统一维护所有非系统专职 Bot 的指令、`public_duty`、`skills/` 与 `scripts/`，并负责全局活经验、用户画像与系统维护群的本机引擎体检。 |
| `default` | 按需创建的长期专职成员 | 长期盯住一个专业领域，将稳定专业能力写入 `public_duty` 与个人指令，积累个人技能与经验并对承接的工作负责；拥有独立关注登记（`register_watch`）与绕过提案者直接提出异议（`object_decision`）的权利。 |
| `eggbot`（已退役，仅历史保留） | 存量实例中的既有 EggBot 记录 | 新安装与新建群不再创建或注入独立 EggBot；存量主机保留其历史消息原作者身份与归档轨迹，团队反思与建议卡片统一转由 Summon 承接。 |

不同群可以复用同一位专员，也可以各自配备专员；每位成员在各群的分身上下文按群隔离，但共享同一份长期专业身份、个人技能与工作会话视野。[角色定义](../capabilities/bot-management/roles.mjs) · [成员服务](../capabilities/bot-management/service.mjs) · [群生命周期](../capabilities/chatroom/room-lifecycle.mjs)

### 2.2 同一个配人需求的三种预期行为

同一句“把视频制作流程定下来，下次沿用”，在团队目录与当前群分工不同时，Summon 的 `team_management` 会走三条确定分支：

| 分支 | 群内外现状 | 应当观察到的行为 |
| --- | --- | --- |
| G01-A | 群内外均无视频负责人 | Summon 查团队目录确认无现成人选后，建立一个合适的长期岗位，邀入当前群并交接第一项具体工作。 |
| G01-B | 团队目录里已有群外视频专员 | Summon 邀请该专员入群，保留同一个成员 ID（自动隔离其旧项目专属路径），交接工作而不重复造人。 |
| G01-D | 群内视频专员已明确接手 | 不重复建岗或重复邀请，成员名单维持原状，其余成员仅在发现方案分歧或方向风险时提出独立判断。 |

### 2.3 四层信息隔离：为什么专员跨项目复用不会串味

早期复用的专员容易把旧项目（例如旧卡牌项目）的仓库路径或数值规矩带到新群里。现行运行时将成员上下文严格切分为四层：

1. **长期专业身份**：岗位职责、核心方法论与用户明确写下的长期红线，随成员永久保留。
2. **个人经验与技能**：成员在 `skills/`、`scripts/` 与 `.local/memory/` 中沉淀的可复用方法；Summon 可在确有真实教训、跨项目串味、职责漂移或用户要求时修订非系统专员的设定与技能文件。
3. **项目绑定资料与规矩**：项目代码路径、附属工作区、项目活规矩板（`memory/rooms/<shortKey>.md`）与 `knowledge/projects/<slug>/` 严格绑定项目与群，并统一以**目录 + 简要摘要 + 完整可读文件入口**交付给模型按需直读（不再用自然语言正则删改专员指令行）。
4. **临时关注点与独立关注项**：Summon 可通过 `manage_field(action: "set_temporary_focus")` 为群内成员设置带独立版本号的临时关注点，随 `state_diff` 增量送达并在事项结束时显式清除，不污染跨群复用的同一专员，也不破坏静态前缀缓存；专员自身通过 `register_watch` 登记的关注项与 `object_decision` 异议通道受平台保护，召集人无权抹除或关闭。[身份组装](../bot/src/agent/system-prompt.mjs) · [动态关注与异议入口](../capabilities/platform/field-actions.mjs#L61) · [关注管理](../capabilities/platform/field-focus.mjs) · [异议处理](../capabilities/platform/field-decisions.mjs#L93)

---

## 3. 一个 Summon 如何同时接住多件事

```mermaid
flowchart TB
    R["群聊 · 用户原话 · 同伴异议 · 作品"] <--> C["Summon 核心主对话"]
    R <--> P["各专员独立快读与主对话"]
    R --> F["Summon Fast Read"]
    E["定时、监控与工作事件"] --> D["程序归并和记账"]
    D -->|常规回执与心跳| T["任务、进度与等待记录"]
    D -->|需要判断的变化| F
    D -->|关键变化独立送达相关专员| P
    F -->|唤醒或提醒| C
    F -->|按职责并行投递| W["team_management · progress · research"]
    T <-->|按需读写| W
    C <-->|目标、结果与待决问题| W
    C -->|可由 Summon 承接| A["负责成员与连续 ADE 会话"]
    P -->|可由专员承接| A
    A -->|进度、关键取舍、成果与阻塞| D
    C <-->|按需读写| T
```

同一群可以同时进行创意讨论、例行监控与在建工程：你可以一边问“打包到哪了”或“把角色美术拉进来”，一边继续讨论玩法设计，进度查询和配人不必排队等深度研究结束。

| 内部上下文 | 读取什么 | 可以决定什么 | 何时交回核心主对话 |
| --- | --- | --- | --- |
| **快读（Fast Read）** | 新事件、当前关注点、活跃对话与等待项 | 目标列表、动作（`record` / `wake` / `hint` / `interrupt`）与按需升档 | 需要理解新目标、处理同伴异议或重新判断方向 |
| **核心主对话** | 用户原话、相关历史、群内观点、当前承诺、关键作品与未决问题 | 与用户交流、组织独立探索、提出方向与分工、在授权内决定下一步 | 本身就是群内公开表态与统筹的唯一 Summon 身份 |
| **团队管理（`team_management`）** | 岗位目录、个人指令、临时关注点、模型能力与额度 | 落实已明确的查人、邀请、建岗、提示词与技能维护 | 涉及改变长期职责、资源边界或讨论方向 |
| **任务与进度（`progress`）** | 目标、宏观阶段、会话、回执、异常与交付版本 | 归并进展、维护面板、直接回答可核实的状态查询、发现遗漏 | 目标变化、关键决定、首个作品需要判断、持续卡住或存在争议 |
| **专项研究与执行（`research` / ADE）** | 具体问题、必要原件、双工作区、工具与现有会话 | 独立调研或在授权范围内执行，返回结果、依据与不确定性 | 发现前提有误、需要扩大范围或形成可判断的作品 |

### 单一事实投影与按需只读研究

- **可恢复的群状态摘要（`room_state_summary`）**：每次组装上下文时由程序直接从群成员、工作区、目标、在途会话、提议与异议、未决问题、交付版本、临时关注点及更新阻塞记录生成紧凑状态摘要，成员之间不再靠内部长消息互相复述全群进度。[群状态摘要](../capabilities/platform/room-state-summary.mjs) · [统一分发](../bot/src/runtime/dispatch.mjs)
- **统一主对话内动态升档与通道隔离**：高难度判断在原核心主对话内通过 `elevated_deep` / `requested_effort` 升级聊天推理深度，不再分裂出与普通主对话抢活的独立深聊公开会话，也解除“每群同一时间仅一人可深思”的独占限制；`team_management` 与 `progress` 工作对话保持常规推理档位、按 `work_kind` 限制 `manage_field` 子动作范围（提案与授权裁决归口核心主对话），并在多目标并行扇出时感知兄弟通道避免重复起草。
- **赋能型调查与按需只读研究助手（并行不阻塞主对话）**：主对话、内部工作对话（`research` / `progress` / `team_management`）及全部辅助模型（`fast_read`、`task_observer`、`pulse_glance`、`reflection`、`room_dreamer`、门禁语义核验）通过受管调查通道（`aux_investigation` / `aux-tool-loop.mjs`）默认开放完整的调查取证工具：`read`、`find`、`web_search`、直挂真实工作区的 `exec`（不再强切入空 `research-scratch` 隔离目录）以及按需只读工作引擎 `open_session(access:"read")`。`research` 目标并行运行不阻塞主对话、绑定活跃目标版本、不干扰 `TaskObserver` 正式工程进度，所有研究结论（含超大结果无损落盘路径）通过 `research.findings` 私下回传核心主对话，绝不绕过主对话直接公开发言或另起竞争工程线。[共享辅助工具循环](../bot/src/runtime/aux-tool-loop.mjs) · [深思后端解析](../capabilities/models/deep-resolver.mjs) · [成员级深思状态](../bot/src/runtime/deep-track-state.mjs) · [只读引擎研究](../bot/src/runtime/deep-engine-runner.mjs)

---

## 4. 独立快读、多目标路由与同伴纠偏

### 4.1 程序优先，再把真正需要判断的变化送给相关人

1. **确定的事由程序直接消化**：普通命令、心跳、相同状态与自动重试由程序更新活动时间和计数，不调用快读或任务观察模型；明确停止指令最先送达受影响的执行入口，直接 `@` 点名与明确回复直达目标成员。[程序优先观察轨](../bot/src/runtime/task-observer.mjs) · [执行回执](../capabilities/platform/execution-receipts.mjs)
2. **多目标路由取代单一 `quiet / main`**：快读围绕“**多想一次，可能改变哪项决定**”输出一组目标与动作，空目标即安静旁听：
   - `record`：程序更新事实或进度，归属明确时跳过模型唤醒；
   - `wake`：启动或续接负责该事项的主对话或工作对话；
   - `hint`：向在途对话补充新原文或新证据，保留现有工作；
   - `interrupt`：请求中断并重读，由平台按权限与引擎实际能力处理暂停/停止/续接。

| 群里发生的事 | 直接去向 | 何时唤醒核心主对话 |
| --- | --- | --- |
| “把团队里已有的角色美术拉进来” | `team_management` 查目录并按权限邀请 | 多位候选人取舍影响项目，或需要新建长期岗位 |
| “打包到哪了” | `progress` 读取最新构建状态并可简短直答 | 实际产物与先前承诺冲突，需要调整交付计划 |
| “原方案先停，换成自由接敌” | 平台优先停止，进度记录影响，原 ADE 会话收到更正 | 同步唤醒主对话，确认哪些约定仍有效、哪些工作可恢复 |
| “第一关能跑了，但全程都在看脚下” | 核心主对话与相关专员独立收到作品反馈 | 立即重审玩法方向，而不只是把进度记为完成 |

### 4.2 识别“看起来合理、仍值得质疑”的方案

- 取消群主优先等待，移除“已有负责人就保持沉默”的抑制指令；成员在理解问题时可用 `register_watch` 登记自己等待的关键信号（例如“战斗流程首次具体化时，审视玩家为何会主动换人”）。
- 即使提案来自 Summon 且表面逻辑自洽，相关专员仍可独立思考、绕过提案者公开指出影响与替代路径，并通过 `object_decision` 将异议绑定到在途目标。
- 讨论自然停下：群里的一条赞同、已知进度或重复日志不会触发全员互评；无新依据时等待下一次真实证据、约定时间或用户输入，避免空转循环。[快读路由](../bot/src/runtime/fast-read.mjs) · [判读与多目标](../bot/src/runtime/fast-read-decision.mjs) · [连续消息保护](../capabilities/platform/delivery-guards.mjs)

---

## 5. 工作入口边界与连续工程主线

快读无法拦住同一轮主对话里连续发生的“刚提出想法、立刻全面开工”。因此，平台在 `open_session`、`send_input` 与直写附属代码工作区共享同一条**工作入口边界检查**。[派工契约](../capabilities/platform/contract-work.mjs) · [会话准备与边界检查](../capabilities/platform/session-preparation.mjs) · [提议与异议](../capabilities/platform/cognition-decisions.mjs)

### 5.1 讨论、提案与施工分层推进

| 到达工作入口时的状态 | 运行时动作 |
| --- | --- |
| 用户仅要求讨论（`inquiry`），或只授权了局部范围 | 严格沿用已授权范围；内部计划、Bot 转述或同伴赞同都不能擅自扩大授权。 |
| 已授权的明确工作，无关联争议 | 直接交给负责成员执行，不额外增加多余评审仪式。 |
| 操作依赖尚未解决的重大 AI 提议（`proposal`） | 提议先落盘并公开到群里；若存在明确用户边界（`discuss_only`、`partial_sample` 未扩权、`rejected` 否决、未解决的用户异议或锁定的阶段门禁），入口继续硬拦；若用户已授权全面执行（`full_execute`），AI 内部 `pending_review`、同轮提议或纯 Bot 异议以**软提醒（`proposal_notices`）**告知主对话，由 AI 自行权衡是先收齐同伴意见/做小样还是直接推进；只读调研（`access: "read"`）与限定小样（`sample_scope: true`）可随时并行推进。 |
| 收到同伴反例、小样结果或用户决定 | 结合原目标明确保留、调整或撤销哪项选择，更新依据后按新范围续接；用户经 `decision_feedback` 仅放行 `authorization_scope: "partial_sample"` 时立刻放行局部小样并继续拦截全面工程写入，直至取得 `full_execute` 放行。 |

### 5.2 向同一条 ADE 会话交接与持续纠偏

- **三层交接**：启动或续接工作引擎时，平台按三层装配上下文——① 用户原始依据（原话、附件与后续更正）、② 群里认可的方向与体验目标、③ 本次边界与自由度（含 `first_feedback_point` 首个可判断反馈点），将工程内部实现细节留给执行引擎。
- **在途变更与版本同步**：平台记录每条会话上次实际送达的目标版本（`goal_revision`）与房间停止代次（`stop_epoch`）。通过 `send_input` 改道或续接原生会话时，运行时显式送达变更摘要、用户原话引用、仍生效约束与已被撤销的做法；旧方向失效或收到停止信号时优先中断并按真实能力反馈状态。[追加输入同步](../capabilities/platform/execution-input.mjs) · [引擎续接装配](../capabilities/services/exec-launch.mjs)
- **交付与采纳分开记账**：步骤完成、成果已交付、用户已采纳分别记录，任务观察器不再单方面宣布用户目标完结；若用户否决了某一版本，系统将反馈关联到对应产物版本与被否决原因，并自动重开受影响选择，后续再遇同类题材自动召回历史否决记录。[任务更新与重开](../capabilities/platform/task-update.mjs) · [交付结果](../capabilities/platform/cognition-results.mjs) · [工作案例归档](../capabilities/platform/cognition-work-cases.mjs)

---

## 6. 运行时可靠性与记忆底座

SuperBot 体系建立在一整套防“假性失忆”与防信息丢失的运行时基础设施之上：

- **动作保留裁剪与精准估算**：按供应商实际输入结构估算上下文 token，裁剪时优先保住当前用户要求、最新纠正与停止指令、未完成操作及最近完整的工具调用/回执整组（避免只剩半截工具调用或刚读完文件就被裁掉），极端超长时保存最小续做状态而不空转重试。[估算与投影](../bot/src/context/projection.mjs) · [群历史裁剪](../bot/src/context/transcript-pruning.mjs#L218)
- **读图事实与重载状态分离**：分别记录“当时读到的版本”与“此刻能否重新读取”；旧图换版、过大或不可访问时保留历史状态并附当前原因，不把旧成功误报成过去读图失败。[读图事实保护](../bot/src/agent/model-images.mjs)
- **周期强反思检查点与防重复发/派工**：主对话连续 `exec`、轻量 `pi` 多步与同版本重复 `read` 全部取消硬阻断，改为在触发点注入强硬反思提示（经 AI 判断确实需要时允许继续执行）；`read` 缓存签名含 `lines` 且仅在非活跃终态且新旧版本均可信相等时复用；消息发送（精确同文+同目标防抖，移除模糊相似度吞消息）与派工复用已落盘调用记录，取消事务同步落盘防止旧回执复活已停任务。[工具调用与反思检查点](../bot/src/agent/tool-invocation.mjs) · [同步取消事务](../capabilities/platform/tool-execution.mjs) · [启动恢复](../capabilities/platform/platform-startup.mjs)
- **全仓零语言依赖与原话完整溯源**：移除全部自然语言词表、正则和字数阈值预判，严格按结构化身份、引用与回复关系区分“引发本轮的消息”与“定义目标的用户原话”；用户原话、决策、异议与引擎/工具结果零静默截断，超大内容无损落盘至 `capabilities/tool-spills/` 并交付路径与总字数/总行数。[原话溯源](../capabilities/platform/cognition-origin.mjs)
- **完整本地历史读取与推理档位审计**：本地历史扫描取消 2M+6M 切头切尾与关键词抽样，直接提供完整可读会话文件与双向问答提取；`usage.sqlite` 端到端记录 `requested_effort`、`policy_effort`、`sent_effort`、`reasoning_status`、`turn_kind` 与 `prune_stage`，让策略意图与实际推理档位完全透明可查。[本地历史扫描](../capabilities/platform/local-history-scanner.mjs) · [会话提取](../capabilities/platform/history-turns.mjs#L33) · [用量与推理审计](../bot/src/agent/usage.mjs)

---

## 延伸阅读

- [系统总体架构](ARCHITECTURE.zh-CN.md)（双工作区、三层作用域记忆与状态存储）
- [模型路由与执行连接](MODEL_CONNECTIONS.zh-CN.md)（按用途选模、深思后端解析与平权工作引擎）
- [主动协作与后台注意场设计](PROACTIVE_ASSISTANCE.zh-CN.md)（L1–L5 主动性、授权边界与注意场演进）
- [安全与凭据架构](SECURITY_ARCHITECTURE.zh-CN.md)（`vault.enc`、HTTP Secret Broker 与统一脱敏核）
- [真实运行案例与实测指标](REAL_WORLD_CASES.zh-CN.md)
