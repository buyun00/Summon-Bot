[English](ATTENTION_SURFACE.md) | 简体中文

# 注意力水面、过渡关注与群生命周期统一设计方案

**设计基线 · 2026-12-21 · 初始源码基线 v0.9.8（前端方案已定稿：方案 1 · 主群纸卡轻缩进下拉）**

> **当前状态说明**：本文档定义 Summon Bot 顶层信息架构与极简界面的演进设计，将现有的 [主动协作与后台注意场](PROACTIVE_ASSISTANCE.zh-CN.md)（`AttentionField`）从后台调度引擎延伸为**注意力水面（Attention Surface）**——在不破坏 Cybercab 极简界面的前提下，统一解决主群过载、零碎小活无处安放以及“对话坟场 / 群坟场”堆积问题。**Phase 1–4（后端注意场底座、`detach_to_focus` 抽离、升格建议与后台静默策略、Web/桌面端/Lite、SwiftUI 原生 iOS 与 Kotlin/Compose 原生 Android 方案 1 全端同步）均已实装落地**。落地实现遵守全仓「赋能而非束缚、零语言词表」最高红线（见 [项目开发约定](../AGENTS.md)）。

---

## 1. 第一性原理与问题诊断

Summon Bot 用**“静态 Bot 群”**解决了传统对话式 ADE（如 ChatGPT、Codex、Claude Code）在大工程里“几十个会话人肉粘上下文、团队无法长期沉淀”的顽疾。但在日常同时覆盖**随手搜索、零碎小活、跨群通知与长期大项目**时，现有结构暴露出三处根因错位：

| 痛点现象 | 根因诊断 | 现行代码位置 |
| --- | --- | --- |
| **主群过载发乱** | `Summon` 主群同时承载**被动推送流**（跨群通知、待确认、提醒）与**主动做事流**（随手搜、持续追问、一次性小活）；且主群 `room_presentation: "companion"` 隐藏正式工作带，小活体验割裂。 | [角色职责](../capabilities/bot-management/roles.mjs#L10) · [主群动态流](../web/frontend/app/hub-feed.js) · [工作状态带](../web/frontend/app/work-band.js#L9-L62) |
| **零碎小活无中间态** | 只有“主群”和“新建正式群”两个极端：随手小活建正式群心理成本高，塞主群又和通知杂烩混流。 | [群生命周期](../capabilities/chatroom/room-lifecycle.mjs#L189-L250) |
| **双坟场隐患** | 照搬对话式 ADE 加回「＋ 新对话 / 最近对话列表」会退化成**对话坟场**；而临时小项目群若全靠人工右键归档，又会持续积累成**群坟场**。 | [侧栏组织](../web/frontend/app/sidebar.js#L130-L195) · [群归档冻结](../capabilities/chatroom/service.mjs#L328) |

### 五条不可动摇的设计公理

1. **「群（Room）」继续是大任务与多会话协作的唯一管理顶层**：绝不在群之上再抽象一层“跨群大任务”看板去架空群。
2. **绝不让用户再次面对「对话列表」**：全产品不设「＋ 新对话」入口，不维护 ChatGPT 式无限增长的历史会话列表。
3. **严格守住 Cybercab 极简界面**：**当前轻量任务归属 `Summon` 主群卡片下方的轻缩进下拉（方案 1）**；原有群聊列表基本保持不动；**群聊聊天界面零新增控件**，绝不滑向堆满按钮、进度条与多栏面板的“飞机驾驶舱”。
4. **以 `AttentionField` 统一驱动升级、保活与降级**：高张力项浮出水面，低张力项按半衰期自然静默下沉收纳，反复复燃与资产沉淀自然凝结升格。
5. **严格区分「热收纳（注意力退场）」与「硬封存（运行停机）」**：自动退场进「群助手」只移出主侧栏视野，不锁死聊天、不断开 Webhook 与定时监控；全程零自然语言词表、零字数/轮次硬阈值。

---

## 2. 四态生命周期与张力相变模型

所有话题与群统一落在同一套四态生命周期内，用户在主群自然开口即可，无需提前选择“搜索 / 小活 / 建群”模式：

```mermaid
flowchart TD
    Hub["0. 主群前台 · Summon<br/>单轮随手问 / 跨群通知 / 提醒"]
    Focus["1. 主群下拉轻量任务 · Focus 过渡态<br/>归属主群下拉 · 最多 5 项 · 短半衰期"]
    Project["2. 正式项目群 · Project<br/>大活与多会话唯一顶层 · 长半衰期"]
    Shelf["3. 群助手 · 热收纳 Shelved<br/>不占侧栏 · 不断线 · 直聊即重浮"]
    Archive["硬封存 · Archived<br/>用户显式停用 · 暂停自动唤醒与 Webhook"]

    Hub -->|"语义判断话题深入 / 启动后台小活<br/>平滑抽离（带原上下文，主群留极轻路标）"| Focus
    Focus -->|"跨天持续复燃 / 挂代码仓 / 需专员分工 / 用户拍板<br/>原地改字段升格（零搬家）"| Project
    Focus -->|"无保活锁且张力自然冷却 / 超 5 项挤出 / 用户点收下"| Shelf
    Project -->|"非置顶且无保活锁，长周期张力彻底冷却"| Shelf
    Shelf -->|"搜回直发新消息 / 外部新证据充能"| Focus
    Shelf -->|"原正式项目群被新消息或外部事件唤醒"| Project
    Project -.->|"用户显式手动停用"| Archive
    Shelf -.->|"用户显式手动停用"| Archive
```

### 各阶段职责与相变边界

| 生命周期阶段 | 底层标记 | UI 位置与视觉特征 | 升级 / 降级去向 |
| --- | --- | --- | --- |
| **0. 主群前台** | `room_lifecycle: "hub"` | 侧栏顶部原版 `Summon` 纸叠卡片；承接单轮快问、提醒、全局偏好与跨群动态。 | 单轮答完即止，0 残留；一旦展开深入或起小活，由 Summon 语义触发平滑抽离至 **1**。 |
| **1. 主群下拉轻量任务（过渡观察）** | `room_lifecycle: "focus"` | **紧贴 `Summon` 卡片下方轻缩进下拉（最多 5 项，无条目时完全不显示）**；脱离主群干扰，复用现有单行工作带，默认屏蔽 `team_management` 主动建团。 | **降级 → 3（热收纳）**：无保活锁时随短半衰期（默认 24h）冷却，或超 5 项挤出能量最低空闲项，或用户点「收下并收纳」立即退场。<br>**升级 → 2（原地转正）**：跨天持续复燃、挂载外部代码工作区、需配多专员或用户操作 → 原地改 `room_lifecycle: "project"`。 |
| **2. 正式项目群（大活顶层）** | `room_lifecycle: "project"` | **保持现有置顶瓷砖与群聊单行列表原貌不变**；不加额外多行树枝或状态面板。 | **置顶群（`shelf_policy: "pinned"`）**：永久锚定，免疫清退。<br>**非置顶群**：无保活锁且长半衰期（默认 7–14 天窗口）彻底冷却后，自动热收纳至 **3**，消除群坟场。 |
| **3. 群助手（热收纳）** | `shelved_at != null` | 沿用并升级侧栏底部既有「归档群助手」行 → **「群助手」**（按最近活跃排序，顶部搜索框全局秒查）。 | **热休眠不冻结**：点入直接发消息即可续聊并自动重浮回主列表；启用中的 Webhook / 定时规则持续有效。 |
| **4. 硬封存（停机）** | `archived_at != null` | 群助手内标明「已停用」；保留历史资料与消息。 | 仅由用户显式手动操作触发或恢复；暂停 Bot 自动唤醒、定时任务与 Webhook 执行。 |

---

## 3. 复用 `AttentionField` 的物理法则与保活硬锁

本方案不另起第二套“热度调度系统”，直接复用现行 [AttentionField](../capabilities/platform/attention-field.mjs) 与 [AttentionScheduler](../capabilities/platform/attention-scheduler.mjs) 的既有物理模型（参见 [主动协作与后台注意场设计](PROACTIVE_ASSISTANCE.zh-CN.md#lifecycle)）：

### 3.1 能量衰减与真实证据充能

- **同一衰减函数**：直接沿用 [`effectiveEnergy(tension, nowMs)`](../capabilities/platform/attention-values.mjs#L133-L143) 按 `last_evidence_at` 与 `decay_half_life_hours` 做指数衰减：

$$
E(t) = E_0 \cdot 2^{-(t - t_{\text{evidence}})/H}
$$

- **按形态区分半衰期（惯性）**：
  - `focus` 轻量任务：短半衰期（默认 $H = 24\text{ h}$），退场阈值 $E_{\min} = 0.25$（约连续 48 小时无任何新证据即自然冷却收纳；若活跃 Focus 超出 5 项，优先淘汰无保活锁且 $E(t)$ 最低者）。
  - 非置顶 `project` 正式群：长半衰期（默认 $H = 168\text{ h}$，即 7 天），退场阈值 $E_{\min} = 0.25$（约连续 14 天无新证据且无未完承诺时，静默热收纳进群助手）。
- **防假保活（严格独立原始证据）**：沿用 [`EVIDENCE_KINDS`](../capabilities/platform/attention-values.mjs#L37-L44) 与 [`mergeEvidenceRefs`](../capabilities/platform/attention-values.mjs#L94-L108)——仅当出现新的 `user_message`、`user_action`、`external_event`、`tool_result` 或 `engine_receipt` 时才刷新 `last_evidence_at` 并充能；Bot 内部转述、心跳轮询或后台整理绝不制造假活跃。
- **未来时间窗口回浮（向前引力 `resurface_at`）**：当话题绑定明确未来节点（如周一讨论周末出游、下周航班/会议、月底截止日）时，AI 可通过 `detach_to_focus(resurface_at, resurface_reason)` 或 `manage_field(action:"set_room_horizon")` 在房间生命周期张力上锚定回浮时间。工作日照常冷却沉底不占侧栏；临近窗口时由后台 0-token 扫描触发 `horizon_resurface` 唤醒本房间 Summon 主控——先校验时效（已取消/过期则保持静默、房间绝不乱弹），仍有效时按需联网核实实时变量（天气、花况、开放状态、待办要点）并自然发一句简短提示，由这条新消息把房间有机顶回水面（附带未读锁与真实预览）。若用户曾手动「收下并收纳」或清空 `resurface_at`，该锚点失效绝不诈尸。

### 3.2 四条确定性保活硬锁（0-token，绝不误清退）

任意 `focus` 或 `project` 房间只要命中以下任一条，**绝对禁止自动热收纳**：

1. **显式锚定锁**：内置系统群（`Summon`、`系统维护`）或 `shelf_policy === "pinned"`（用户手动置顶的核心群），永久常驻主列表。
2. **行动承诺锁（`action`）**：群内存在任意活跃后台会话（`opening` / `running` / `submitted` / `waiting` / `queued` / `needs_input` / `awaiting_input`）或处于活跃推进中的任务目标。
3. **交互未决锁（`interaction`）**：群内存在未答复的结构化 `prompt`、未解除的 `awaiting_reply` 或处于锁定状态的阶段门控（`gate.locked === true`）。
4. **未读结果锁**：群内存在用户尚未查看的最新回复或刚交付的成果（用户未读标记未追平前绝不静默收走）。

### 3.3 热收纳与硬封存的运行时差异

现行代码在 [`ChatroomService.send`](../capabilities/chatroom/service.mjs#L328)、[`RoomLifecycle`](../capabilities/chatroom/room-lifecycle.mjs#L267) 与 [`RoomNotifications`](../capabilities/platform/room-notifications.mjs#L35) 中将 `archivedAt` 视为硬停机。拆清两层语义后：

| 运行能力 | 热收纳（`shelved_at != null`） | 硬封存（`archived_at != null`） |
| --- | --- | --- |
| 在主侧栏占位 | 否（收进底部「群助手」） | 否（收进「群助手 · 已停用」） |
| 直接发消息续聊 | **允许**（发送即自动解除 `shelved_at` 并充能重浮，无需先点恢复） | 禁止（需先手动移出停用） |
| 入站 Webhook 与定时唤醒 | **照常运行**；重要播报按规则 `surface_to_summon` 上浮 | 全部暂停 |
| 后台纯收推送防打扰 | 支持 `shelf_policy: "quiet_background"`（如 TeslaMate 行程群）：事件照收、摘要照上浮，但**不因外部 Webhook 反复把该群顶回主侧栏** | 停收 |
| 记忆、双工作区与全局搜索 | 100% 完整保留，随时秒搜直达 | 保留只读历史 |

### 3.4 零语言依赖边界（程序 vs AI 分工）

- **程序层（0-token，纯结构化事实）**：计算 `effectiveEnergy`、校验四条保活硬锁、执行超 5 项与冷却自动热收纳、记录跨天独立复访次数等结构化升级信号。
- **AI 层（纯语义判断）**：
  1. **何时抽离（Hub → Focus）**：由主群 Summon 结合对话语义判断——仅将真正一次性问完即走的单轮快查留在主群；一旦用户围绕同一件事开始连续追问展开（无论生活日常如周末出游/行程规划/选品，还是工作探讨/后台多步小活），即果断抽离至 Focus，不写“满 N 轮”或“满 N 字”死规则；
  2. **何时建议或执行升格（Focus → Project）**：对于纯讨论/跨天复燃的轻量主题，由 Summon 在自然回复中顺口提示升格（绝不把零碎闲聊塞进正式群列表）；当用户明确要求把当前轻量主题拉成群 / 升级为正式群，**或该话题在用户明确执行授权下实质转入长期多阶段项目开发 / 多路并行工程制作（如新建或挂接外部工程工作区、立项正式执行任务或需多专员协作）** 时，由当前 Focus 主控 Summon 直接调用 `promote_focus` 将其**原地升级**（可一步顺带改名、加专员、挂工作区），不残留重复轻量条目，也不另建空群；若用户主动通过客户端菜单点击升级且群内尚无专员，平台会自动向主控投递轻量 `room_promoted` 唤醒以评估动态配人（不中断在途会话）。正式项目群任意阶段均向主控提供完整的平台可复用专员目录（`available_team_bots`），不限消息条数也不截断。

---

## 4. 主群平滑抽离与无感切焦协议

### 4.1 抽离工具 `detach_to_focus`

在 [`contract-rooms.mjs`](../capabilities/platform/contract-rooms.mjs) 新增仅对 `Summon` 主群主控开放的轻量工具 `detach_to_focus`：

- **输入参数**：
  - `title`（必填）：简洁直观的主题名（如“家用 NAS 选型对比”“12 月发票 Excel 整理”）；
  - `carry_message_ids`（必填，数组）：主群中确属本话题的原始消息 ID / `#seq`（由 Summon 精准挑选，**严禁把穿插在中间的无关通知或另一条问答一起夹带过去**）；
  - `opening_note`（可选）：交接给新 Focus 首轮的简明目标与约束（若本轮仍需继续调研或起后台小活）；
  - `initial_half_life_hours`（可选）：默认 24 小时；
  - `resurface_at` / `resurface_reason`（可选）：未来关键时间窗口（带时区 ISO 时间）与事由，用于在冷却沉底后临近该时间窗口时自然唤醒并回浮。
- **服务端原子执行顺序**：
  1. 创建轻量房间：`mode: "group"`、`room_lifecycle: "focus"`、`room_presentation: "work"`、`initiative_policy: "important_only"`、`origin_room: { kind: "room", id: "room-default-summon" }`、`skip_welcome: true`，成员仅 `["user", summon.id]`（不注入多余成员）；
  2. 将 `carry_message_ids` 对应的用户与 Bot 原消息（含附件、引用与时间戳）按原序迁入新 Focus，保留 `detached_from_message_id` 溯源标记；
  3. 在主群原位置将这些消息折叠替换为一条极轻的居中单行路标：
     `card: { kind: "focus_handoff", status: "open", title, target_room_id, folded_message_ids }`（视觉呈现为极克制的单行胶囊 `已单独展开「<title>」›`）；主群原始时间轴渲染时跳过已被 `folded_message_ids` 收纳的旧气泡，主群立刻恢复清爽；
  4. 为新 Focus 写入初始 `AttentionField` 生命周期张力（`domain: "room.work"`、`energy: 0.85`、`decay_half_life_hours: 24`、`evidence_refs` 绑定原始用户消息）；
  5. 若本轮还有未完成的回答或需要启动的后台小活，立刻在新 Focus 作用域内继续执行（**严禁在主群与新 Focus 两边同时跑会话**）；
  6. 通过 SSE 广播结构化事件 `focus_detached: { source_room_id, target_room_id, title, trigger_message_id, trigger_created_at, folded_message_ids }`（优先于主群路标消息刷新下发，避免主群先闪空再跳转）。

### 4.2 客户端温和跟焦规则（不打断、不抢屏、不加顶部大横幅）

客户端收到 `focus_detached`（或主群实时刷新首次观测到新折叠路标时兜底触发，按 `target_room_id` 去重）后，当**同时满足**以下全部条件时，预取新 Focus 消息并平滑无闪烁切入新 Focus（同时确保主群下拉处于展开态）：

1. 当前激活聊天视图正停留在 `Summon` 主群（移动端处于会话详情而非会话列表；**不要求**桌面窗口在模型思考的十几秒内始终保持 OS 焦点，避免切去查资料再切回时原地迷失）；
2. 主群输入框草稿、附件、引用、回复/跨群回复均为空，且未处于发送中或输入法组合态（IME composing）；
3. 主群中在 `trigger_message_id` / `trigger_created_at` 之后没有用户新发出的未折叠消息（穿插在前的历史问答不影响判断）。

- **极简切换体验**：不往聊天窗口顶部加横幅或工具条，仅在主群原位保留单行路标，左侧 `Summon` 下拉平滑浮出并高亮该子行；若不满足自动跟焦条件，则绝不抢屏，仅在主群下拉内安静亮起新行。

---

## 5. 前端显示方案（已定稿：方案 1 · 极简 Cybercab 主群下拉）

经前端交互原型比选，最终敲定**方案 1**：**轻量任务作为 `Summon` 主群的轻缩进下拉；原有群聊列表基本保持不动；群聊界面零新增控件。**

### 5.1 侧栏结构与方案 1 视觉规范

```text
┌──────────────────────────┐
│  Summon                  │
│  ┌────────────────────┐  │  ← 原版 Summon 纸叠英雄卡（外观保持不变）
│  │ 🟢 Summon      3 ▾ │  │     有活跃 Focus 时仅在右上角露极轻计数与 ▾
│  │ TeslaMate · 到家…   │  │     无活跃 Focus 时与现行卡片 100% 一致
│  └────────────────────┘  │
│    │ ● 家用 NAS 选型 04:18│  ← 方案 1：卡片下方轻缩进极淡竖线挂 1–5 行
│    │ ● 12 月发票整理      │     • 每行仅「微状态点 + 标题（运行中带计时）」
│    │ · AI 播客选题大纲    │     • 零内联按钮、零百分比条、零状态标签
│                          │     • 右键 / 悬停 ⋯ 才露「升级为群聊 / 收下并收纳」
│  ┌────┐ ┌────┐ ┌────┐   │
│  │开发│ │雾港│ │运维│   │  ← 原有置顶瓷砖（保持原貌，永不清退）
│  └────┘ └────┘ └────┘   │
│                          │
│  群聊 ▾             ⌕ ＋ │  ← 原有群聊单行列表（保持原貌不动）
│  ○ 博客图床迁移     12天前│     冷却后由张力自动热收纳至下方群助手
│  📦 群助手 3             │  ← 沿用原归档群助手行，升级为热收纳直聊即重浮
│                          │
│  系统 ▾                  │
│  ○ 系统维护              │
└──────────────────────────┘
```

**方案 1 关键样式与交互约束**（复用 [hub.css](../web/frontend/cybercab/hub.css#L1-L70) 与 [sidebar.js](../web/frontend/app/sidebar.js#L110-L195)）：

1. **原版主群卡零破坏**：保留 `.summon-hub-card-wrap` 暖棉纸手绘叠卡与暗色极简边框；仅当存在 1–5 个活跃 Focus 时，在主群卡片右上角显示极轻的折叠切换芯片（运行中附一个呼吸小点 + 数量 + `▾` / `▸`），点击可随时一键收起或展开下拉子行。
2. **下拉子行极致克制**：
   - 紧贴主群卡下方，左侧缩进并附一条极淡细竖线（`border-left: 1.5px solid var(--line)`），从视觉上清晰表达“从属于 Summon 主群的临时子项”，绝不被误认为新对话列表；
   - 每行严格只含 `6px 状态点` + `单行截断标题`（仅运行中在右侧显示紧凑计时），**禁止出现内联按钮、能量百分比文字、进度条或副标题**；
   - 排序遵循：待处理/运行中优先，其余按 `effective_energy` 降序，软上限 5 条；
   - 「升级为群聊」与「收下并收纳」统一收进**右键菜单**、**悬停行尾 `⋯` 菜单**，以及点击顶部浮动标题胶囊展开的**原生详情抽屉**。
3. **下方列表原貌不动**：现有置顶 3 列瓷砖、自定义分组、群聊单行列表、系统群全部保持原版样式；底部原「归档群助手」直接演进为「群助手」，外观保持同款单行入口，打开后热收纳群点入即可直聊重浮，硬停用群单独标注「已停用」。

### 5.2 群聊界面“零新增控件”铁律

- **正式项目群与 Focus 轻量主题共用同一套纯净 Cybercab 聊天窗**（[chat.js](../web/frontend/app/chat.js)、[cybercab.css](../web/frontend/cybercab.css#L369-L446)）：
  - 顶部只有浮动标题胶囊（无水平分割线）；
  - 中间只有纯净消息气泡；
  - 底部只有浮动输入框与既有的单行 `composer-work-band`（有活跃执行时自然出现，点击按需展开 `execution-drawer`，无需新增顶部胶囊条、右侧轨、底部多卡坞或额外状态横幅）。
- **Focus 专属操作隐藏在原生详情抽屉里**：点击 Focus 顶部的浮动标题胶囊展开右侧详情面板（[room-details.js](../web/frontend/app/room-details.js)），在里面提供克制的两个操作项——「升级为正式群聊」与「收下并归入群助手」，保持主画布绝对干净。

---

## 6. 数据模型、协议与 API 变更规范

遵循「不为旧版本保留兼容层，现有数据一次性转换到当前格式」原则（见 [项目开发约定](../AGENTS.md)）：

### 6.1 房间存储与投影字段

修改 [room-lifecycle.mjs](../capabilities/chatroom/room-lifecycle.mjs) 与 [ChatroomService.projectRoom](../capabilities/chatroom/service.mjs#L114-L138)：

- `room_lifecycle`: `'hub' | 'focus' | 'project'`
  - 一次性启动迁移：`room-default-summon` 置为 `'hub'`，其余既有非系统群置为 `'project'`，`room-default-bot-maintenance` 保留 `is_maintenance: true`。
- `shelved_at`: `string | null`（ISO 时间戳；非空即收纳进「群助手」，允许发消息并自动清除该字段重浮）。
- `shelf_policy`: `'auto' | 'pinned' | 'quiet_background'`
  - 默认值：内置群为 `'pinned'`，其余新建房间为 `'auto'`；
  - 客户端原仅保存在本地的置顶列表在首次同步时上行同步为 `shelf_policy: "pinned"`，实现四端置顶与免疫清退语义统一。
- `archived_at`: `string | null`（继续保留，专指用户显式硬停机/封存）。
- 只读投影字段 `attention`：`{ energy, last_evidence_at, keep_alive_locked, promote_suggested }`（仅用于排序、保活判断与详情侧栏提示，不在侧栏行外露多余数字）。

### 6.2 Gateway API 与协议 3 同步

修改 [activity-routes.mjs](../capabilities/gateway/activity-routes.mjs#L31-L88) 与 [room-routes.mjs](../capabilities/gateway/room-routes.mjs)：

| 接口 / 事件 | 用途 | 核心行为 |
| --- | --- | --- |
| `GET /api/state`（`buildState`） | 扩展房间快照 | `rooms` 返回水面可见房间（`!archived_at && !shelved_at`，含 `hub`、`focus`、`project`），新增 `shelvedRooms`（`!archived_at && shelved_at`），保留 `archivedRooms`（`archived_at`）；同步每群 `room_lifecycle`、`shelf_policy` 与 `attention`。 |
| `POST /api/rooms/:id/promote` & 工具 `promote_focus` | Focus 原地升格 | 校验 `room_lifecycle === "focus"`，原子置为 `"project"`、清除 `shelved_at`、可选同步改名/拉人/挂工作区/设收纳策略、刷新 `revision` 与 `room` 事件；保留全部消息、热会话与工作区，不另建重复群。用户手动升级且群内尚无专员时，同步触发轻量 `room_promoted` 唤醒主控评估动态配人。 |
| `POST /api/rooms/:id/shelve` | 手动收下并收纳 | 置 `shelved_at = now`（置顶群或系统群拒绝），若存在 Focus 生命周期张力则标记 `resolved`；不中断 Webhook 与历史可读性。 |
| `POST /api/rooms/:id/unshelve` | 显式拉回水面 | 清除 `shelved_at`，对生命周期张力按 `user_action` 证据重新充能。 |
| `PATCH /api/rooms/:id/shelf-policy` | 切换清退策略 | 支持 `auto` / `pinned` / `quiet_background`（系统内置群不可改），四端实时同步。 |
| `POST /api/rooms/:id/messages`（既有） | 热收纳直聊重浮 | 当目标房间 `shelved_at != null` 且 `!archived_at` 时直接放行发送；若 `shelf_policy !== "quiet_background"`，同事务清除 `shelved_at` 并充能浮回主列表（Focus 回到主群下拉，Project 回到群聊列表）。 |
| SSE 事件 `focus_detached` | 平滑跟焦信号 | 携带 `{ source_room_id, target_room_id, title, trigger_message_id, folded_message_ids }` 供客户端执行温和跟焦。 |

### 6.3 后台张力清退与升格扫描（0-token 周期任务）

在 [activation-nerves.mjs](../capabilities/platform/activation-nerves.mjs) / [attention-scheduler.mjs](../capabilities/platform/attention-scheduler.mjs) 的既有低频心跳内挂入纯程序评估器 `reconcileAttentionSurface(nowMs)`：

1. 遍历全部未封存房间（排除内置系统群）：依据活跃会话、任务状态、未答 `prompt`、门控锁定与用户未读水位计算 `keep_alive_locked` 与当前 `effectiveEnergy`。
2. **Focus 槽位与冷却收敛**：
   - 未锁定且 `effectiveEnergy < 0.25` 的 Focus → 自动置 `shelved_at = now` 收纳进群助手；
   - 水面上仍活跃的 Focus 超过 5 项时，对无保活锁的项按 `effectiveEnergy` 升序淘汰至 ≤ 5 项（若全部 5+ 项均被活跃执行或未答 `prompt` 锁住，优先尊重保活锁，结算后立即收敛）。
3. **非置顶 Project 冷却收敛**：
   - `shelf_policy === "auto"`、无保活锁、且长半衰期 `effectiveEnergy < 0.25` → 自动置 `shelved_at = now` 静默收纳进群助手。
4. **Focus 升格信号检测（0-token 结构特征）**：
   - 若某活跃 Focus 命中以下任一结构化信号（且未被用户忽略）：① 绑定外部附属代码工作区；② 存在 `intent === "execute"` 的活跃执行项目任务；③ 跨 ≥ 3 个独立自然日持续获得 `user_message` 充能；④ 成员数增至 > 2 → 置 `promote_suggested: true`，供 Summon 结合当前是否已转入正式工程制作决定直接原地升格或在详情面板/回复中轻提示。

### 6.4 提示词与角色行为边界

- 更新 [`summonHubLeadDuty`](../capabilities/bot-management/roles.mjs#L10)：仅将真正单轮问完即走的快查、提醒与通知处理留在主群；一旦用户围绕同一件事开始连续追问（含日常出游/选品/规划等轻话题）或需要发起后台多步小活，即果断调 `detach_to_focus` 精准带上相关原消息平滑抽离。
- 更新 [`buildSystemSections`](../bot/src/agent/system-prompt.mjs#L102-L170)：针对 `room_lifecycle === "focus"` 的轻量上下文，纯讨论与随手小活保持轻快、不走建团仪式；当用户明确要求建群 / 升级，或在明确执行授权下实质转入长期多阶段项目开发/多路并行制作时，直接调用 `promote_focus` 原地升级当前空间并按需配人，绝不改调 `create_room` 另起重复空群。正式项目群主控在任意阶段均可看到完整的 `available_team_bots` 目录并动态复用或补建专员。

---

## 7. 四端改造范围与分阶段实施顺序

遵守双轨开发流程（先后端与桌面/Web 实测定稿，再同步 iOS / Android，最后升版本统一发版）：

| 阶段 | 目标 | 核心涉及文件 |
| --- | --- | --- |
| **Phase 1：后端张力水面底座** | 房间新增 `room_lifecycle` / `shelved_at` / `shelf_policy` 与一次性迁移；解耦热收纳与硬封存；实现 `reconcileAttentionSurface` 0-token 衰减清退与四条保活硬锁；`buildState` 透出 `shelvedRooms` 与 `attention`。 | [room-lifecycle.mjs](../capabilities/chatroom/room-lifecycle.mjs) · [service.mjs](../capabilities/chatroom/service.mjs) · [attention-field.mjs](../capabilities/platform/attention-field.mjs) · [attention-scheduler.mjs](../capabilities/platform/attention-scheduler.mjs) · [activation-nerves.mjs](../capabilities/platform/activation-nerves.mjs) · [activity-routes.mjs](../capabilities/gateway/activity-routes.mjs) · [room-routes.mjs](../capabilities/gateway/room-routes.mjs) |
| **Phase 2：主群平滑抽离 + Web/桌面方案 1 落地** | 实现 `detach_to_focus` 工具与主群 `focus_handoff` 极轻路标；实现方案 1 侧栏（Summon 主群卡下轻缩进下拉 ≤5 + 右键/`⋯` 菜单 + 群助手热收纳直聊重浮，群聊列表与聊天界面零新增冗余控件）；接入温和跟焦与详情侧栏升格/收下入口，在桌面客户端实测打磨定稿。 | [contract-rooms.mjs](../capabilities/platform/contract-rooms.mjs) · [roles.mjs](../capabilities/bot-management/roles.mjs) · [system-prompt.mjs](../bot/src/agent/system-prompt.mjs) · [sidebar.js](../web/frontend/app/sidebar.js) · [hub.css](../web/frontend/cybercab/hub.css) · [hub-feed.js](../web/frontend/app/hub-feed.js) · [room-details.js](../web/frontend/app/room-details.js) |
| **Phase 3：升格建议与后台静默群策略** | 接通 Focus 跨天复燃 / 挂工作区 `promote_suggested` 信号与纯后台 Webhook 群的 `quiet_background` 配置项。 | [room-details.js](../web/frontend/app/room-details.js) · [room-routes.mjs](../capabilities/gateway/room-routes.mjs) · [attention-scheduler.mjs](../capabilities/platform/attention-scheduler.mjs) |
| **Phase 4：iOS / Android 原生端同步** | 同步模型字段、`shelvedRooms` 热收纳直聊重浮、方案 1 主群轻缩进下拉、详情页升格/收下与 `focus_detached` 温和跟焦（聊天主画布同样零新增控件）。 | iOS：[SummonModels.swift](../ios/Summon/Models/SummonModels.swift) · [ConversationListView.swift](../ios/Summon/Views/ConversationListView.swift) · [ConversationEntriesView.swift](../ios/Summon/Views/ConversationEntriesView.swift) · [ConversationDirectory.swift](../ios/Summon/Views/ConversationDirectory.swift) · [DetailsViews.swift](../ios/Summon/Views/DetailsViews.swift)<br>Android：[RoomModels.kt](../android/app/src/main/java/org/lin0/relay/RoomModels.kt) · [HomeConversations.kt](../android/app/src/main/java/org/lin0/relay/HomeConversations.kt) · [HomeRows.kt](../android/app/src/main/java/org/lin0/relay/HomeRows.kt) · [DetailsScreens.kt](../android/app/src/main/java/org/lin0/relay/DetailsScreens.kt) · [DetailsLifecycle.kt](../android/app/src/main/java/org/lin0/relay/DetailsLifecycle.kt) |

---

## 8. 明确的非目标与护栏

1. **绝不增加「＋ 新对话」按钮或侧栏历史对话列表**，避免退回传统对话式 ADE 的会话管理负担。
2. **绝不在「群」之上叠加“跨群大任务”概念或独立 Kanban 看板页**，保持「群 = 多会话大任务唯一顶层」。
3. **绝不破坏 Cybercab 极简界面**：不给群聊画布新增顶部任务条、右侧并行轨、底部多卡坞或大横幅；不给原有群聊列表增加多行树枝或外露按钮堆砌。
4. **绝不引入自然语言关键词词表、消息字数或固定轮次硬阈值**来机械决定话题抽离或升级。
5. **绝不因自动热收纳静默丢弃未完任务、未读结果、待拍板请求或启用中的外部 Webhook**。

## 延伸阅读

- [主动协作与后台注意场设计](PROACTIVE_ASSISTANCE.zh-CN.md)（`AttentionField`、张力类型、授权与调度数学模型）
- [SuperBot 体系、内置角色与同伴协作](SUPERBOT.zh-CN.md)（统一主控、并行工作对话与独立同伴纠偏）
- [系统总体架构](ARCHITECTURE.zh-CN.md)（双工作区、三层作用域记忆与全仓赋能红线）
