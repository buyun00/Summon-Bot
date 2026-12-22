<div align="center">

<img src="web/frontend/icons/icon-192.png" alt="Summon Bot" width="88" />

# Summon Bot

**部署在你电脑上的新一代多 Bot 群聊助理**：基于 **SuperBot 协作体系**，告别单对话混乱与人肉多会话编排，让一群会分工、会纠错、会记事的 AI Bot 替你把活干完，把时间留给自己冲咖啡。

**A Next-Gen Local Multi-Bot Group Assistant** · Powered by the **SuperBot Architecture** — beyond single-thread chaos and manual session juggling, a team of AI Bots that divide work, challenge mistakes, and remember for you, leaving you time to brew your own coffee.

![Group Chat](https://img.shields.io/badge/Workflow-Multi--Bot_Group_Chat-477A54?style=flat-square)
![SuperBot](https://img.shields.io/badge/Architecture-SuperBot_Parallel_Lanes-A87932?style=flat-square)
![Split Layer](https://img.shields.io/badge/Chat_%26_Work-Never_Freezes-597C91?style=flat-square)
![Clients](https://img.shields.io/badge/Clients-Web_%7C_Desktop_%7C_iOS_26_%7C_Android-2C4C66?style=flat-square)

[![Source and docs checks](https://github.com/buyun00/Summon-Bot/actions/workflows/source-checks.yml/badge.svg?branch=main)](https://github.com/buyun00/Summon-Bot/actions/workflows/source-checks.yml)
[![End-to-end replay](https://github.com/buyun00/Summon-Bot/actions/workflows/replay.yml/badge.svg?branch=main)](https://github.com/buyun00/Summon-Bot/actions/workflows/replay.yml)

[反馈问题 / Report an issue](https://github.com/buyun00/Summon-Bot/issues/new/choose) · [参与贡献](.github/CONTRIBUTING.zh-CN.md) / [Contribute](.github/CONTRIBUTING.md) · [私密安全报告 / Report a vulnerability](https://github.com/buyun00/Summon-Bot/security/advisories/new)

</div>

---

<a id="top"></a>

<details>
<summary>
  <strong>简体中文</strong><br />
  <picture>
    <img src="docs/assets/readme-guide-zh.svg" alt="Summon 导览：概念流程导览、SuperBot 体系、真实生产案例、日常场景与竞品对比" width="100%" />
  </picture>
</summary>

*点开下方配图，可按原尺寸阅读图中文字。下方三联图为概念流程导览，真实常驻主机上的生产协作轨迹见[真实运行案例与实测指标](docs/REAL_WORLD_CASES.zh-CN.md)。*

<p align="center">
  <a href="docs/assets/readme-story-1-zh.svg"><img src="docs/assets/readme-story-1-zh.svg" alt="Summon Bot 流程导览（1 / 3）：00 阅读导览指出 Summon 的 Bot 不是套头衔的赛博 Cosplay，而是长期负责一个领域的真实感赛博岗位，背后由 ① 独立多目标快读（无群主前置等待，常规进度由代码直接吸收）、② SuperBot 主聊 × 并行工作对话（team_management / progress / research 并行）、③ 后台并行执行与双工作区（Codex / CC / Pi 平等协作）三层解耦支撑；随后演示《雾港远征》中 01 Summon 通过并行 team_management 工作对话按复用优先与四层隔离自动配置 @关卡策划 入群。" width="100%" /></a><br/>
  <a href="docs/assets/readme-story-2-zh.svg"><img src="docs/assets/readme-story-2-zh.svg" alt="Summon Bot 流程导览（2 / 3）：02 ① 独立多目标快读让各成员无需等群主先开口即可独立判断静默、唤醒或打断，无关消息静默记入收件箱不刷群，并在策划想重下 FFmpeg 时由工程专员免 @ 分享本机路径与技能；03 ② 群主对话与 ③ 后台执行会话双层分离，后台并行跑 CLI 与战报 HTML 两路 Codex，平台硬门禁（403 room_send_forbidden）禁止执行器刷群，前台照常聊雪原章；04 随口补充 0 字节 blank.png 与前后两列时，快读唤醒 Summon，主对话用 send_input 同步 goal_revision 将补充送入同一 Codex 会话，引擎异常由系统维护群的 Summon 群外修复桥接脚本。" width="100%" /></a><br/>
  <a href="docs/assets/readme-story-3-zh.svg"><img src="docs/assets/readme-story-3-zh.svg" alt="Summon Bot 流程导览（3 / 3）：05 先好的先交（10:06 report.json、10:07 report.html 引用原提问）、稳定主线加显式前缀缓存断点、经 record_memory 三作用域写入本群项目规约（自动挂载给引擎）与全局经验，后台独立路由的 RoomDreamer 整理历史；06 按用途为独立快读、SuperBot 主对话与平等工作引擎（Codex / CC / AGY / Pi）分层配模型与动态思考档，usage.sqlite 全链路审计 Token、费用与实际思考档。" width="100%" /></a>
</p>

---

## SuperBot 体系：一个统一群主 × 独立专员同伴

早期版本里，群主与独立建制角色 EggBot 分开运行，团队配人、进度跟踪与日常聊天容易互相打断。如今 Summon Bot 完成了 **SuperBot 架构重构**——**独立 EggBot 已正式退役**，团队建制能力全面并入统一的 **Summon**；同时保留并强化了“扁平同伴网络”，让每位专员都是真正独立、敢提异议的长期同事。

### 1. 一个核心主对话 × 三条并行工作对话

每个群内默认有且只有一位内置群主 **Summon**，它对外呈现为单一连贯的身份，对内通过“1 条核心主对话 + 3 条可复用并行工作对话”隔离节奏，避免重管理事务卡住前台聊天：

| 对话通道 | 职责定位 | 运行特征 |
| --- | --- | --- |
| **核心主对话** | 与你对齐目标、拍板方向、复核与交付成果 | 始终保持上下文干净专注，不被琐碎派单和执行日志淹没 |
| **`team_management`** | 承接原 EggBot 的全部建制与专员配置职责 | 并行盘点全局专员目录，按**四层隔离**安全复用或新建专员，不阻塞主聊 |
| **`progress`** | 与代码优先的 **`TaskObserver`** 协同跟进执行进度 | 常规启停/状态变更由代码直接写入 `room_state_summary`，异常或决策点再唤醒模型 |
| **`research`** | 面向大仓库、文档与资料的按需只读深调研 | 可按需并行拉起多路只读研究（不再按群锁死唯一研究），带证据回流主聊 |

### 2. 四层专员隔离与独立同伴纠错

- **跨项目复用不串味（四层隔离）**：`team_management` 复用既有专员时，将 **角色本体 / 用户事实 / 跨项目工作经验 / 项目专属规约** 严格拆成四层——专员可以带着跨项目手艺去支援新项目，却绝不会把上个项目的私有目录或临时规矩带进新群。
- **独立多目标快读，告别群主前置等待**：每条群消息不再先等群主表态再转派，而是由群内所有相关成员并行独立快读，各自做出静默（`record`）、唤醒（`wake`）、运行中补提示（`hint`）或紧急打断（`interrupt`）决策；遇到高风险或歧义消息可按需自动抬升快读思考档（`elevated_effort`）。
- **主动关注与直发异议**：领域专员可以通过 `register_watch` 持续盯住本领域关切，一旦发现同事或主控的方案存在隐患或事实偏差，可直接发出 `object_decision` 提出异议，而非被动听令。

### 3. 执行入口边界与连续改造（10% → 100%）

- **先定方向，再动大工程**：面对需求模糊或高投入改造，SuperBot 会先在群里给出轻方案或样稿（`proposal`）确认，再启动重型执行，避免闷头返工。
- **三层任务交接 + 途中平滑改道**：交给后台工作引擎的每项任务都遵循**不可违背目标边界 / 当前可逆基线 / 本次交付物与验证要求**三层结构；你在群里临时补充需求时，主对话通过 `send_input` 同步 `goal_revision` 进入同一执行会话，连续推进而不重开丢上下文，并严格区分“成品已交付”与“用户已采纳”。

### 4. 双工作区 × 三作用域记忆

- **双工作区保持代码仓绝对干净**：每个群自动配备**群默认工作区**（`ws-room-<roomId>`，存放方案 `docs/`、参考 `refs/`、成品 `artifacts/`，文档变更自动更新轻量索引），同时可按需挂载 0..N 个**附加项目工作区**（只留项目源码，绝不混入讨论草稿），支持工作区间直接复制文件。
- **`record_memory` 三作用域记忆**：沉淀记忆不再靠零散写文件，而是通过统一的 `record_memory` 分流到**全局用户画像（`host-profile.md`）**、**全局跨项目经验（`host-experience.md`）**与**本群项目规约（Room Project Playbook，自动挂载给本群启动的每一个工作引擎）**；`RoomDreamer` 支持独立模型路由，在后台异步整理历史摘要。

### 5. 零明文凭据安全 × 平等多工作引擎

- **零明文加密保险箱与 HTTP Secret Broker**：模型密钥、API 凭据与会话令牌统一保存在 OS 级加密的 **`config/vault.enc`**，零污染网关 `process.env`；外部工作引擎按会话最小权限通过 **HTTP Secret Broker（`api_grants`）** 或结构化 `env` 获取授权，全链路经统一脱敏内核防护。
- **多引擎平等协作 + 思考档全链路审计**：`Codex`、`Claude Code`、`Antigravity (AGY)`、`Grok Build`、`OpenCode`、进程内 `Pi` 与 `exec` **完全平等**，不再锁定全局主引擎，遇到 429 限流或配额冷却时自动接力；`usage.sqlite` 同步审计 Token、费用与实际生效的推理思考档。

> 完整机制、代码路径与状态流转图见 [SuperBot 体系、内置角色与同伴协作](docs/SUPERBOT.zh-CN.md) 与 [系统总体架构](docs/ARCHITECTURE.zh-CN.md)。

---

## 真实生产案例实录（脱敏）

相比概念演示，以下两个长期跑在作者常驻主机上的真实生产案例更能说明 Summon Bot 的实际协作深度（已对服务器 IP、个人健康数值、具体地址与本地路径脱敏；注：以下案例记录于 2026 年 11–12 月 `0.7.x` 阶段并原样保留历史角色名，当时由独立 EggBot 负责的团队建制与派生分群职责现已统一并入 Summon SuperBot 的 `team_management` 工作对话。完整时间线与代码入口见[真实运行案例与实测指标](docs/REAL_WORLD_CASES.zh-CN.md)）：

### 1. 健身与健康管理（openGym 端到端上线）

- **极低人工介入完成全栈上线**：用户只发了 **1 句开场需求**（整合自托管 openGym 云端容器、手机前端与快捷指令数据上报），全程再补 **3 句极短补充/拍板 + 点 2 次交互卡片**，约 **40 分钟**内完成了勘察、后端改版部署、独立复核、源码进 Git、入站 Webhook 跑通与 **4 篇**长期共享知识文档沉淀。
- **后台调度与零刷屏降噪**：系统自动调度了 **49 个工作会话**，跨 **4 种引擎**（`exec` 44、`pi` 2、`codex` 2、`opencode` 1）。43 条 Bot 消息中有 **22 条（51%）为纯 `details` 静默内部交接**，前台不刷屏打扰用户。
- **真实的同伴互相纠错**：建制阶段优先复用团队已有对口专员而非重复建人；三路只读勘察中，工程专员静默纠正主控任务卡误判（实测无独立 DB、线上为文件落盘）并叫停重复侦察，主控反手用实测 JSON 纠正分析师对体重记录停更的误读，分析师复核后当场撤回原结论并写明字段错因。

### 2. 车载行程自动播报（TeslaMate 长期常驻）

- **按事务建专用群与平滑演进**：自动派生「TeslaMate 行程通知」专群隔离高频通知；累计 **131 个会话**（跨 `exec` / `agy` / `codex` / `pi`）将早期临时接收脚本演进为正式入站 Webhook，并由主控在工位内部静默结案了一次旁路哨兵误报。
- **习惯与地点记忆跨天生效**：用户交代一次常去地点别称与“仅播报行程与掉线告警”的偏好后，后续多天真实开车触发 Webhook 时自动把坐标译成熟悉地点并输出极简口语总结。

### 3. 本机账本实测样本（单机透明口径）

来自同一常驻主机 `usage.sqlite`（2026-11-27 ～ 2026-12-02 11:30 UTC+8，4,118 条含完整缓存字段的成功调用，跨 `0.7.x` 多版；注：作者单机自述，公开仓不含原始账本）：全部用途加权输入缓存命中率 **92.19%**（群主对话 **92.71%**、Pi 工作会话 **91.68%**、快读 **51.79%**）；516 次快读调用中位耗时 **1.16 秒**、P95 **11.43 秒**（仅统计快读模型耗时，取决于所配模型与供应商延迟）。详情见[真实运行案例与实测指标](docs/REAL_WORLD_CASES.zh-CN.md#本机用量与缓存实测样本)。

---

## 快速安装与上手

- **直接下载安装包**：从 [GitHub Releases](https://github.com/buyun00/Summon-Bot/releases) 获取 Windows（x64）或 macOS（Apple Silicon）桌面端安装包，以及 Android APK；iOS 可加入 [TestFlight](https://testflight.apple.com/join/quWXakuV)。
- **开箱自动初始化**：桌面端内嵌本机运行时（本机入口 `http://127.0.0.1:8787`），新电脑首次安装自动将数据存放在系统用户目录（Windows：`%APPDATA%\Relay\data`，macOS：`~/Library/Application Support/Relay/data`），凭据默认写入加密的 `config/vault.enc`；如需自定义数据目录或默认中转 Hub，可在本地 `.env`（参考 [.env.example](.env.example)）中设置 `SUMMON_DATA_ROOT` 与 `SUMMON_HUB_URL`。
- **一步接通启用**：打开客户端后配置至少一个聊天模型（支持 Codex/Grok 订阅导入，以及 OpenAI、Anthropic、DeepSeek、OpenRouter 或兼容接口）即可直接进入系统维护群；本机已装工作引擎（内置支持 Codex、Claude Code、Antigravity、Grok Build、OpenCode 与进程内 Pi，以及高信号本机 CLI 轻感知）后台平等自动发现，无需预设主引擎。

---

## Less is More：从驾驶舱到 Cybercab

打开市面上许多 AI 工作台或协同工具的教学视频，往往第一件事就是先花半小时学习它们发明的新概念：什么是“工作区”、什么是“看板流转”、什么是“节点连线图”、怎么调配一堆角色参数……整个软件像把一台**满墙仪表盘的飞机驾驶舱**搬到了你面前，还没开始干正事，人先要和复杂的面板与概念斗智斗勇。

<p align="center">
  <a href="docs/assets/readme-cmp-cybercab-zh.svg"><img src="docs/assets/readme-cmp-cybercab-zh.svg" alt="设计哲学 Less is More（不是满墙仪表的飞机驾驶舱，而是连方向盘都没有的 Cybercab）：左侧传统重型 AI 工作台堆满工作区与看板概念、节点连线流程图、角色 Prompt 旋钮和 45 分钟入门教学视频，让人坐在满墙仪表的驾驶舱里手忙脚乱；右侧 Summon Bot 像坐进连方向盘都没有的 Cybercab，唯一界面就是最熟悉的干净群聊，说出目的地直接由 Summon 自动配人与多路并行出发。" width="100%" /></a>
</p>

**Summon Bot 的设计哲学恰恰相反：Less is More —— 我们做的是 Cybercab。**

**Cybercab** 是特斯拉推出的**连方向盘、油门和刹车踏板都没有的全自动驾驶专车**。你拉开车门坐进去，面前没有任何需要你去操控的复杂仪表盘，你只需要告诉它**你想去哪里**，车子就会自己带你抵达。

我们认为，**AI 时代的工具不应该再是让人考飞行员执照的复杂仪器，而应该是一辆直指目标的自动驾驶座舱**。在 Summon Bot 里，我们砍掉了一切多余的面板与概念，只留下你每天都在用的**群聊窗口**——你只管像平时聊天一样说出目的地，剩下的组队、分工、写代码、纠错和交付，都在 SuperBot 与同伴协作链路里自动推进。

---

## 为什么要创建 Bot？

很多“多 Agent”工具让人觉得鸡肋，是因为它们本质上只是**赛博 Cosplay**——给同一个大模型硬套上“资深架构师”“测试总监”之类的角色提示词，按预设剧本轮流寒暄两句，会话一关全部失忆，最后干活和串上下文的还是你自己。

**Summon Bot 创建专职 Bot 的出发点完全不同**：我们不是在演职场过家家，而是在为你组建一群**真正长时间负责一个领域的真实感赛博岗位**。一个岗位值不值得单独建 Bot，只看五件实在的事：

- **长期盯死一个领域，而不是用完即丢**：无论是负责项目代码与容器的 `@openGym 工程维护`、把关视觉规范的 `@前端视觉`、守着线上节点的 `@运维工程师`，还是长期跟踪恢复指标的 `@健康与训练分析师`，每位 Bot 都拥有独立、干净、不被其他杂事污染的领域上下文，跨天跨周持续对这一摊事负责。
- **独立视角及时纠错，而不是一味顺着你说**：单对话大模型最容易越聊越顺从、陪着你一起掉进盲区；但在 Summon 群里，不同岗位各自守着自己的边界——工程专员能用实测代码推翻主控的错误假设，发现隐患时可通过 `object_decision` 直接提出异议，同伴间的审活与对账通过静默 `details` 在幕后完成，不刷屏却把关到位。
- **该出手时主动参与，无关时静默不抢话**：依托独立多目标快读层（无需等群主先表态，输出 `record` / `wake` / `hint` / `interrupt`，必要时按需抬升思考档），Bot 既不是必须手动 `@` 才动一下的提线木偶，也不是每句话都要插嘴刷屏的复读机——常规进度由代码直接吸收，无关讨论安静旁听，触及自身领域或发现队友走弯路时再切入主对话接手或救场。
- **三作用域持久化记忆 + 独立后台整理**：你在群里拍板的偏好红线、工具取向与项目规约，主对话当轮即可经 `record_memory` 写入全局用户画像（`host-profile.md`）、全局活经验（`host-experience.md`）、**本群项目规约（自动挂载给本群所有工作引擎）**或 Bot 私有记忆。主对话系统提示置顶不可突破的硬边界，规则遵循“本轮明确纠正 > 本群约定 > 个人指令/记忆 > 角色默认 > 通用默认”；后台 `RoomDreamer` 支持独立模型路由，参照单一真相源 `room_state_summary` 异步整理长期摘要。
- **长期维护本领域的专业文档与资产**：真实岗位的价值不止于聊天，更在于把零散讨论沉淀成可复用的活资产——群默认工作区里自动索引的方案与文档、跨项目复用的个人技能脚本（`skills/` / `scripts/`），以及系统维护群里对工作引擎桥接脚本（`engines/<id>/bridge.mjs`）的自检与热修复，越用越像一支磨合已久的真团队。

> 也正因为每个 Bot 都是真实岗位而非固定剧本，你**不需要**开局手写一堆繁琐的角色模板——只管在群里聊目标，Summon 的 `team_management` 并行工作对话会按**四层隔离**优先从已有团队目录中复用对口成员，真正出现长期职责缺口时才自动招进新专员。

---

## Summon Bot 的日常使用场景

以下展示 Summon Bot 作为**通用多 Bot 群聊工作台**的几类常见用法（配图为流程示意，实际对接外部服务器或个人服务取决于本机工具、加密凭据保险箱与入站 Webhook 配置）：

### 1. 网页开发

缺什么专员，Summon 会在后台并行自动配人。

<p align="center">
  <a href="docs/assets/readme-scene-1-zh.svg"><img src="docs/assets/readme-scene-1-zh.svg" alt="网页开发对话示意（官网改版项目群 · SuperBot 自动招人组队）：你（14:10）：我们要给新产品做一个极简官网，首屏要有实时交互演示，顺带把亮暗双主题和移动端适配也一起做好。｜Summon（14:10）：没问题，Next.js 框架、交互演示组件和部署脚本由我负责。不过视觉规范、亮暗配色 Token 和响应式细节，最好有位专职前端视觉长期把关。｜Summon（14:11，team_management · 自动配人）：已邀请新成员 @前端视觉 入群，专门负责首屏栅格、亮暗主题与移动端排版。｜前端视觉（14:11）：大家好！我已按极简纸感风格拟好了 3 套首屏栅格与亮暗配色 Token，同步照顾了手机端单列折叠，先发一版给大家定方向？" width="100%" /></a>
</p>

- **不用开局配齐角色模板**：做官网改版、产品原型或内部系统时，不需要一上来就写完整 PRD 或手动创建四五个角色提示词，像日常讨论一样提出方向即可。
- **SuperBot 并行建制，复用不串味**：**Summon** 在主聊推进需求的同时，通过独立的 `team_management` 工作对话评估长期职责缺口——优先按四层隔离复用已有对口专员，确实缺少岗位时才自动新建并拉群交接背景。

---

### 2. 服务器维护

平时安静旁听不刷屏，关键时刻免 `@` 主动拦住风险。

<p align="center">
  <a href="docs/assets/readme-scene-2-zh.svg"><img src="docs/assets/readme-scene-2-zh.svg" alt="服务器维护对话示意（线上服务运维群 · 独立快读与免 @ 救场）：你（21:05）：刚收到告警，新加坡节点反向代理报 502 了，先帮我查下最近 10 分钟的 Nginx 错误日志。［独立快读：运维专员直接接手；Summon 与架构专员旁听保持静默］｜运维专员（21:06）：定位到了，上游 Node 进程 OOM 重启导致连接断开。我先执行 systemctl restart nginx 并清掉 /var/cache/nginx 缓存目录？｜架构专员（21:06，未被 @ · 主动拦住风险）：先别硬重启和删全量缓存！用保险箱凭据先导出一份堆快照再平滑 reload，保住现场：［🔐 {{vault:ops_sg}}］｜运维专员（21:07）：幸好拦住了！已用保险箱凭据导出堆快照并平滑 reload，服务恢复 200，正在排查泄漏点。" width="100%" /></a>
</p>

- **独立快读、无关静默，绝不抢话刷屏**：每条消息由各成员并行独立快读，无需等群主先表态。当你让运维专员排查 502 告警时，运维专员直接接手，Summon 与架构专员在各自收件箱内静默记录，不向群里刷屏。
- **发现隐患免 `@` 主动拦住 + 零明文凭据保护**：架构或安全专员旁听到高风险操作时可直接发出异议劝阻；经隐私输入窗（`secret` 卡片）收集的密码与密钥加密存入 `config/vault.enc`，CLI 命令通过 `{{vault:...}}` 占位符在启动瞬间注入，HTTP 调用走会话级 Secret Broker（`api_grants`），回显统一经脱敏内核过滤，绝不泄露到聊天正文或模型上下文。

---

### 3. 全栈开发

后台多路跑代码和迁移，前台照常继续聊下一模块。

<p align="center">
  <a href="docs/assets/readme-scene-3-zh.svg"><img src="docs/assets/readme-scene-3-zh.svg" alt="全栈开发对话示意（全栈开发协作群 · 聊干双层分离）：你（15:20）：好，那现在开工把用户鉴权 API 迁移到新库，同时把前端登录页和 OAuth 回调联调跑通吧。｜Summon（15:20）：收到，后端迁移脚本与前端登录页改造已拆成两路在后台并行开工。后台写代码不影响我们聊天，趁现在要不要先把下一阶段「安全通知邮件」的字段定了？｜你（15:21）：行，正好不用盯着编译干等！新设备登录提醒要带上登录城市、设备型号和一键下线链接。｜前端视觉（15:21）：明白！我这就把邮件卡片的亮暗两套 HTML 模板和一键安全按钮样式排出来。｜［底部状态条：执行过程（2）· #1 鉴权 API 与数据库迁移（Codex 运行中）｜ #2 登录页与 OAuth 联调（Codex 构建中）· 前台聊天 0 卡顿］" width="100%" /></a>
</p>

- **聊天层与执行层彻底解耦**：普通 AI 编程工具一旦开始跑数据库迁移或前端联调，整个聊天框就会卡住几分钟；在 Summon 群里，“陪你聊天的核心主对话”和“在后台埋头干重活的 Codex / Claude Code / AGY / Pi 等平等工作引擎”彼此独立，执行进程受硬门禁约束（`403 room_send_forbidden`）无法刷群。
- **双工作区隔离 + 代码优先进度感知**：附加项目工作区只保留干净源码，方案与草稿落在群默认工作区；后台跑编译、容器重建或多路只读调研时，确定性 `TaskObserver` 直接更新群状态并由编排层协调边界，前台照常推进下一项决策。

---

### 4. 日程与个人事务管理

在途任务随时改道，长期偏好实时写入并跨天生效。

<p align="center">
  <a href="docs/assets/readme-scene-4-zh.svg"><img src="docs/assets/readme-scene-4-zh.svg" alt="日程管理对话示意（个人日程与事务群 · 在途改道与习惯落盘）：你（08:42）：对了，刚想起来！周四下午 3 点要和王总碰面，正在排的上海出差行程把虹桥高铁改成 11 点那班，午饭和路程时间留宽裕一点。［主对话 steer · 日程助理：已向同一排程会话补充周四 11 点高铁和 15:00 会面］｜日程助理（08:43）：今日待办与待回复客户邮件先整理好了，重点事项已标红；你刚改的高铁与会面已合入行程任务：［📄 today-brief.md］｜日程助理（08:44）：三天上海出差日程也排好了！已切到 11:00 高铁、预留 15:00 与王总会面，可直接导入日历：［📅 shanghai-trip.ics］［📄 trip-plan.md］｜你（08:45）：很顺手！以后我的出差安排默认避开早 8 点前的航班，重要会面前至少留 40 分钟缓冲。［长期习惯已落盘 · 后续每次排差旅与日程自动遵守］" width="100%" /></a>
</p>

- **在同一会话平滑改道**：临时多了一场下午 3 点的会面，直接告诉日程助理即可。快读唤醒负责 Bot 后，主对话用 `send_input({target, kind: "steer", input, interrupt: false})` 连同目标修订（`goal_revision`）同步给同一工作引擎会话；省略 `interrupt: false` 时，`steer` 默认中断当前轮次立即转向。
- **多项事务先好先交**：先整理完的文档或 `.ics` 日历文件先交付，不因另一条后台任务还在跑而卡死。
- **三作用域记忆实时落盘 + 后台兜底**：你交代的长期习惯当轮即可经 `record_memory` 写入 `host-profile.md`、跨项目经验或本群项目规约，后台独立路由的 `RoomDreamer` 也会在空闲后归纳未手动落盘的长期约定。

---

## 和其他 AI 工具相比，体验有何不同？

### 1. Codex / Claude Code

<p align="center">
  <a href="docs/assets/readme-cmp-codex-zh.svg"><img src="docs/assets/readme-cmp-codex-zh.svg" alt="对比 01（Summon Bot vs 传统 Session 式工具如 Codex / Claude Code）：传统 Session 工具虽可插话，但极度消耗人的多对话管理与编排精力——同时开 4 个会话极易陷入手动复制上下文的交接漩涡，且单个长目标常因权限弹窗或环境小 Bug 半路停摆；Summon Bot 由 Summon 和专员在统一群聊里自动拆解并调度后台 Codex / Claude Code / AGY / Pi 等平等引擎稳跑、遇到引擎小报错由维护群自修，最终复测一次交付，让长目标完整高效地跑完。" width="100%" /></a>
</p>

- **解决的不是“能不能插话”，而是“谁来编排与兜底”**：传统 Session 式工具本身也能插话，但一旦任务变复杂，就需要人自己充当多会话编排器——同时盯几个窗口、手动来回贴上下文，极易陷入**多对话交接漩涡**，且一个长目标动辄因为中途切上下文或环境小故障半路中断。
- **群聊统一编排，长目标高效跑完**：Summon Bot 不是取代 Codex / Claude Code，而是把它们与 Antigravity、Grok Build、OpenCode、Pi 一道作为平等的后台执行引擎交给 Summon 与专员统一编排。你只管在群里定目标与拍板，多路调研、连续 `goal_revision` 改道、429 配额冷却切换、故障自修与结果复核由运行时和同伴协同兜底。

---

### 2. Hermes 等“龙虾类”单对话本地助手

<p align="center">
  <a href="docs/assets/readme-cmp-hermes-zh.svg"><img src="docs/assets/readme-cmp-hermes-zh.svg" alt="对比 02（Summon Bot vs Hermes 等龙虾类单对话本地助手）：单对话助手把聊天、命令执行、报错堆栈、日程和代码全挤在一个窗口里，导致意图混杂、执行混乱且长聊压缩后习惯经常遗忘；Summon Bot 作为部署在你电脑上的新一代个人助理 Agent，通过分群协作与专职 Bot 分工（研发主控、日程事务助理、运维与维护 Bot），结合双工作区、record_memory 三作用域记忆与独立路由的 RoomDreamer 沉淀个人习惯、项目规约与跨项目经验。" width="100%" /></a>
</p>

- **新一代本地个人助理架构**：同样部署在你自己的电脑上，Summon Bot 不再把所有事情塞进唯一一个对话窗口里。按项目和事务分群、以双工作区隔离代码与草稿、由不同专职 Bot 各司其职，避免单对话一锅烩带来的意图混杂与执行串台。
- **分工清晰的持久化记忆**：用户画像（`host-profile.md`）、跨项目活经验（`host-experience.md`）、自动挂载给工作引擎的本群项目规约、Bot 私人记忆与 `RoomDreamer` 活体群摘要分层落盘，并在上下文整理时保留关键行动轨迹与未结案任务真相。

---

### 3. Grokbot / OpenBot 等云端个人助手

<p align="center">
  <a href="docs/assets/readme-cmp-grokbot-zh.svg"><img src="docs/assets/readme-cmp-grokbot-zh.svg" alt="对比 03（Summon Bot vs Grokbot / OpenBot 等云端个人助手）：大厂个人 Agent 往往专注在云端虚拟机里尝试对接外卖点咖啡、购物社交等消费级应用，结果变成 AI 帮你点咖啡、真正的代码和重活还得你自己干；Summon Bot 的主数据库与代码执行运行在你自己的电脑上，直接读写本地仓库、调用本机工具并混搭已有模型订阅，把真正的活交给 Summon 完成——过上自己慢慢冲咖啡、让 AI 干活的生活。" width="100%" /></a>
</p>

- **专注把真正的活干完，而非云端炫技**：大厂云端个人 Agent 擅长在云端虚拟机里对接消费级应用生态，但很难深度接管你电脑上的真实项目、代码仓库与本地工具链。
- **自己冲咖啡，让 AI 干活**：Summon Bot 在你的电脑上保存主数据库与加密凭据，读写双工作区并运行代码。聊天可导入本机已有的 Codex、Grok 登录，或配置 Anthropic、DeepSeek 等模型 API；Claude Code、Antigravity 等工具作为平等的独立工作引擎使用。使用云端模型时，推理请求发给所选供应商；用手机远程查看时，默认或自建的中转 Hub 会连接你的在线节点。把能交给 AI 的活交给 Summon，给自己留点时间冲咖啡。

---

### 4. DSH SuperAgent

<p align="center">
  <a href="docs/assets/readme-cmp-superagent-zh.svg"><img src="docs/assets/readme-cmp-superagent-zh.svg" alt="对比 04（Summon Bot vs DSH SuperAgent 中心路由式 Agent）：中心路由式架构把需求、代码日志与工具回执全塞进单一中心主 Session 做唯一判断大脑，上下文混杂膨胀、一次误判全盘跑偏，且子 Agent 被动听令无法相互纠错；Summon Bot 结合 SuperBot（主聊 × 并行工作对话）与独立同伴协作网络，Summon、领域专员、运维专员与评测专员各自保持干净隔离的上下文，独立快读、主动旁听并可直接提出异议相互纠错。" width="100%" /></a>
</p>

- **不是单一大脑硬扛，而是 SuperBot × 独立同伴网络**：中心路由式 Agent 把所有需求、日志、管理与决策压在一个中心主 Session 上，上下文越积越杂、单点误判就会牵连全局，子 Agent 也只能被动听派单。
- **通道解耦 + 上下文隔离 + 直接异议纠错**：Summon 自己先通过“核心主对话 × 并行工作对话”把前台对话和建制/进度/调研解耦，再与多位领域专员组成平等同伴群；每位专员拥有干净的四层隔离上下文与独立快读判断，发现队友或主控走弯路时可直接 `object_decision` 纠偏——一群臭皮匠稳赢单个诸葛亮。

---

## 四端实时接力（Web / 桌面 / 原生移动）

<p align="center">
  <a href="docs/assets/readme-clients-zh.svg"><img src="docs/assets/readme-clients-zh.svg" alt="四端实时同步（Protocol 3）与 Bloub 纸片几何头像、按用途精细记账：涵盖普通网页（Paper / Midnight）、Tauri 桌面端（Win x64 / Mac arm64，复用正式网页并内嵌本机运行时）、iOS 26 原生客户端（SwiftUI Liquid Glass）与 Android 原生客户端（Jetpack Compose），核心业务数据与执行保存在本地电脑，出门拿手机随时查看进度或拍板。" width="100%" /></a>
</p>

- **普通网页**（Paper / Midnight 双主题）
- **Tauri 桌面端**（Windows x64、macOS arm64，复用正式网页并内嵌本机运行时）
- **iOS 26 原生客户端**（SwiftUI Liquid Glass）
- **Android 原生客户端**（Jetpack Compose）

四端统一支持 Protocol 3 实时同步、Bloub 纸片几何动画头像与按用途精细记账（含推理思考档全链路审计）。电脑上开好工，出门冲杯咖啡、拿手机随时看成品或点交互卡拍板下一步。

---

## 🗂️ 深入了解与专项文档

如果你想了解背后的架构、真实案例、权限与部署细节，可以直接查看以下中英双语专项文档：

### 架构、实录与核心机制

- [系统总体架构](docs/ARCHITECTURE.zh-CN.md)
- [SuperBot 体系、内置角色与同伴协作](docs/SUPERBOT.zh-CN.md)
- [主动协作与后台注意场设计](docs/PROACTIVE_ASSISTANCE.zh-CN.md)
- [注意力水面、过渡关注与群生命周期设计](docs/ATTENTION_SURFACE.zh-CN.md)
- [动态群画布与消息阅读体验设计](docs/ROOM_CANVAS.zh-CN.md)
- [安全与凭据架构](docs/SECURITY_ARCHITECTURE.zh-CN.md)
- [真实运行案例与实测指标（脱敏）](docs/REAL_WORLD_CASES.zh-CN.md)
- [模型路由与执行连接](docs/MODEL_CONNECTIONS.zh-CN.md)
- [Agent 接入支持名单](docs/AGENT_CONNECTION_SUPPORT.zh-CN.md)
- [Bloub 纸片几何头像](docs/PAPER_AVATARS.zh-CN.md)
- [网页与 App 访问认证](docs/WEB_AUTH.zh-CN.md)

### 部署、开发与发行

- [交给 AI 部署](docs/DEPLOYMENT.zh-CN.md)
- [运行维护](docs/OPERATIONS.zh-CN.md)
- [开发方式与约定](docs/DEVELOPMENT.zh-CN.md)
- [端到端业务回放框架](tools/replay/README.zh-CN.md)
- [四端发行与自动更新](docs/CLIENT_RELEASES.zh-CN.md)
- [iOS TestFlight 与推送](docs/IOS_TESTFLIGHT.zh-CN.md)
- [macOS 签名与公证](docs/MACOS_SIGNING.zh-CN.md)

## 许可证

Summon Bot 的原创代码和文档采用 [MIT 许可证](LICENSE)。第三方组件和素材适用各自的许可证。

[返回语言导览](#top)

</details>

<details open>
<summary>
  <strong>English</strong><br />
  <picture>
    <img src="docs/assets/readme-guide-en.svg" alt="Summon’s guide to the walkthrough, SuperBot architecture, real-world cases, everyday scenarios, and comparisons" width="100%" />
  </picture>
</summary>

*Open an illustration below to read it at full size. The 3-part comic strip illustrates the core workflow conceptually; for anonymized production traces and measured host telemetry, see [Real-World Production Cases & Telemetry](docs/REAL_WORLD_CASES.md).*

<p align="center">
  <a href="docs/assets/readme-story-1-en.svg"><img src="docs/assets/readme-story-1-en.svg" alt="Summon Bot Walkthrough (1 / 3): 00 SuperBot Architecture explains that Summon Bots are real long-term cyber roles rather than cyber cosplay, backed by 3 decoupled layers (① Independent Fast-Read with no lead-first wait and code-absorbed progress, ② SuperBot Core Chat × Parallel Work Lanes for team_management / progress / research, ③ Equal Background Engines & Dual Workspaces); then illustrates Mistport Expedition where 01 Summon's parallel team_management lane staffs @LevelDesigner under 4-layer isolation." width="100%" /></a><br/>
  <a href="docs/assets/readme-story-2-en.svg"><img src="docs/assets/readme-story-2-en.svg" alt="Summon Bot Walkthrough (2 / 3): 02 ① Independent Fast-Read lets every peer decide quiet, wake, or interrupt without waiting for a lead first, while Infra Bot proactively shares the host ffmpeg skill without @mention; 03 ② Main Room Chat and ③ Background Execution Sessions split so parallel Codex lanes run under the code hard gate (403 room_send_forbidden) while chat plans Chapter 2; 04 Casual mid-build addendum wakes Summon via Fast-Read, and Main Chat syncs send_input + goal_revision into the same Codex session while Summon in the Maintenance Room fixes CLI bridge drift out-of-band." width="100%" /></a><br/>
  <a href="docs/assets/readme-story-3-en.svg"><img src="docs/assets/readme-story-3-en.svg" alt="Summon Bot Walkthrough (3 / 3): 05 Staged verified delivery (10:06 report.json, 10:07 report.html quoting the original request), stable trunk + explicit cache breakpoint, 3-scope record_memory persisting into the Room Playbook (auto-mounted to engines) & global experience, and independently routed RoomDreamer; 06 Model routing & dynamic thinking effort across Independent Fast-Read, SuperBot Core/Work Lanes, and Equal Work Engines (Codex / CC / AGY / Pi), with end-to-end token, cost, and reasoning-effort auditing in usage.sqlite." width="100%" /></a>
</p>

---

## The SuperBot Architecture: One Unified Lead × Independent Peer Specialists

In earlier builds, the room lead and a separate staffing role (EggBot) ran side-by-side, and team staffing or background progress check-ins could interrupt foreground chat. Summon Bot has now undergone a full **SuperBot architecture overhaul**: **standalone EggBot is retired**, its entire staffing and specialist-management role is unified into **Summon**, while every domain specialist remains a truly independent peer who can challenge decisions directly.

### 1. One Core Main Conversation × Three Parallel Work Lanes

Every room has one built-in lead, **Summon**. Externally it acts as a single coherent teammate; internally it separates rhythm across one core main conversation and three resumable parallel work conversations so heavy coordination never stalls foreground chat:

| Conversation Lane | Role & Responsibility | Runtime Behavior |
| --- | --- | --- |
| **Core Main Chat** | Aligns goals, confirms plans, verifies outputs, and delivers results with you | Stays focused and uncluttered by staffing chatter or execution logs |
| **`team_management`** | Absorbs all former EggBot team-staffing & specialist-configuration duties | Audits global specialists in parallel and reuses or creates roles under **4-layer isolation** |
| **`progress`** | Works alongside code-first **`TaskObserver`** to track active work | Routine starts, completions, and retries go straight into `room_state_summary` in code; the model only wakes for anomalies or decisions |
| **`research`** | Need-driven read-only deep investigation across repos, docs, and web/files | Multiple Bots can run read-only research in parallel (no per-room single-research lock) and bring cited evidence back to chat |

### 2. Four-Layer Specialist Isolation & Direct Peer Dissent

- **Cross-project reuse without cross-project bleed**: When `team_management` brings an existing specialist into a new room, Summon cleanly separates **Role Identity / User Facts / Cross-Project Experience / Project-Specific Playbook** across four layers—so a specialist carries craft across projects without leaking another project's paths or temporary conventions.
- **Independent multi-target Fast-Read (no lead-first bottleneck)**: Incoming room messages no longer wait for the lead to speak and relay. Every relevant peer runs Fast-Read independently and chooses `record` (quiet), `wake`, `hint` (mid-run coordination), or `interrupt`, with on-demand `elevated_effort` escalation when messages carry high risk or ambiguity.
- **Active watching & direct dissent**: Specialists can register ongoing domain watches (`register_watch`) and raise direct objections (`object_decision`) the moment they spot a risky command, wrong assumption, or data mismatch—never passive order-takers.

### 3. Execution Entry Boundary & Continuous Delivery ("10% → 100%")

- **Align before heavy rewrites**: For ambiguous or high-cost work, SuperBot proposes a concise plan or lightweight sample (`proposal`) before launching deep execution, eliminating wasted rewrites.
- **Three-layer handoff & live `goal_revision`**: Every work-engine launch carries three explicit layers (**non-negotiable goal boundaries / reversible current baseline / target deliverables & verification**). Mid-flight updates in chat flow straight into the active session via `send_input` with `goal_revision` sync, and the runtime strictly separates "artifact delivered" from "accepted by the user."

### 4. Dual Workspaces × Three-Scope Memory

- **Dual Workspaces keep source repos spotless**: Every room automatically receives a **Room Default Workspace** (`ws-room-<roomId>` with `docs/`, `refs/`, `artifacts/`, and an auto-maintained lightweight doc index), alongside 0..N **Attached Project Workspaces** that hold clean project source code without design drafts, with direct workspace-to-workspace file copying.
- **Unified `record_memory` across three scopes**: Durable knowledge is recorded cleanly into **global user profile (`host-profile.md`)**, **global cross-project experience (`host-experience.md`)**, and the **Room Project Playbook** (automatically mounted into every work engine launched for that room), while **`RoomDreamer`** runs on its own configurable model tier to consolidate room history asynchronously.

### 5. Zero-Plaintext Security × Equal Work Engines

- **Encrypted `vault.enc` & HTTP Secret Broker**: Model API keys, secrets, and session tokens live in OS-encrypted **`config/vault.enc`** (no plaintext `runtime.env` / `vault.json`, zero gateway `process.env` pollution). Work engines receive least-privilege session access via the **HTTP Secret Broker (`api_grants`)** or structured `env` bindings, backed by a unified redaction kernel across logs and chat.
- **Equal engines & end-to-end reasoning-effort audit**: `Codex`, `Claude Code`, `Antigravity (AGY)`, `Grok Build`, `OpenCode`, in-process `Pi`, and `exec` operate as **equal peers** with no global primary-engine lock-in and automatic 429 cooldown handoff. `usage.sqlite` audits tokens, cost estimates, and actual effective reasoning effort end-to-end.

> For the full design, module map, and architecture diagrams, see [SuperBot Architecture, Built-in Roles & Peer Collaboration](docs/SUPERBOT.md) and [System Architecture](docs/ARCHITECTURE.md).

---

## Real-World Production Cases (Anonymized)

Beyond illustrative scenarios, two real production workflows running on the author's always-on host show how Summon Bot handles end-to-end engineering and daily automation (server IPs, personal health metrics, addresses, and local paths are redacted; note that these Nov–Dec 2026 traces preserve verbatim `0.7.x` history—staffing and room-spawning duties performed by EggBot in those logs are now unified into Summon SuperBot's `team_management` lane. Full timelines and code entrypoints are in [Real-World Production Cases & Telemetry](docs/REAL_WORLD_CASES.md)):

### 1. Fitness & Health Management (`openGym` End-to-End Rollout)

- **Minimal human touches, full-stack production rollout**: Starting from **1 opening prompt** (unifying a self-hosted `openGym` cloud container, mobile UI, and phone Shortcut uploads) plus **3 short follow-ups and 2 inline card clicks**, the team completed recon, backend patching, container rebuild & independent verification, Git commit, inbound webhook activation, and **4 living knowledge docs** in ~**40 minutes**.
- **Multi-engine execution & quiet foreground**: The runtime orchestrated **49 background sessions** across **4 engines** (`exec` 44, `pi` 2, `codex` 2, `opencode` 1). Out of 43 Bot messages, **22 (51%) were `details`-only silent internal handoffs**—keeping foreground chat clean.
- **Genuine peer cross-checking**: Staffing reused two existing specialists rather than creating duplicates; during parallel read-only recon, engineering silently corrected the lead's assumption about a database (proving live storage is file-backed) and halted a redundant probe, the lead cross-checked and caught an analyst misreading weight history, and the analyst explicitly retracted two earlier claims after inspecting the raw schema.

### 2. Automated Drive Summaries (`TeslaMate` Always-On Workflow)

- **Topic-isolated room & live evolution**: The system spawned a dedicated `TeslaMate Drive Notifications` room to keep ops chat clean; across **131 sessions** (`exec` / `agy` / `codex` / `pi`), the team migrated an ad-hoc listener to native inbound webhooks on a single user request and resolved a watchdog false-positive alert privately in-desk.
- **Persistent personal preferences & place aliases**: After the user stated recurring place aliases and a "summaries & outage alerts only" rule once, subsequent real drives triggered webhooks that translated coordinates into familiar place labels with brief natural-language summaries.

### 3. Measured Host Telemetry Sample

Aggregated from the same host's `usage.sqlite` (2026-11-27 to 2026-12-02 11:30 UTC+8, 4,118 succeeded calls with complete provider cache fields across `0.7.x` builds; self-reported single-host sample not bundled in the public repo): overall weighted input cache hit rate **92.19%** (room main chat **92.71%**, Pi work sessions **91.68%**, fast-read **51.79%**); median fast-read call latency across 516 succeeded calls was **1.16 s** (P95 **11.43 s**, fast-read calls only, provider-dependent). See [Measured Host Telemetry](docs/REAL_WORLD_CASES.md#measured-host-telemetry--prompt-cache-sample).

---

## Quick Start & Installation

- **Install a prebuilt client**: Download the standalone Windows (x64) or macOS (Apple Silicon) desktop installer or Android APK from [GitHub Releases](https://github.com/buyun00/Summon-Bot/releases), or join iOS via [TestFlight](https://testflight.apple.com/join/quWXakuV).
- **Zero manual path setup on fresh machines**: The desktop app embeds the local runtime (`http://127.0.0.1:8787`), stores data in your standard user profile directory (`%APPDATA%\Relay\data` on Windows, `~/Library/Application Support/Relay/data` on macOS), and saves secrets into OS-encrypted `config/vault.enc`. Custom data roots or default Relay Hub URLs can be configured via `.env` (see [.env.example](.env.example)).
- **Single-step onboarding**: Configure at least one chat model (Codex/Grok subscription import or OpenAI, Anthropic, DeepSeek, OpenRouter, or custom endpoints) to enter the Maintenance Room directly; installed local work engines (built-in support for Codex, Claude Code, Antigravity, Grok Build, OpenCode, in-process Pi, plus lightweight local CLI discovery) are discovered equally in the background without locking in a primary engine.

---

## Less is More: From Cockpit to Cybercab

Open a tutorial video for most AI workbenches today, and the first half hour is almost always spent studying the tool's own vocabulary: *what is a Workspace, how to maintain Kanban state columns, how to wire up node-graph workflows, how to tune five role prompt knobs...* The software feels like a **jet-engine cockpit** packed with switches and gauges, forcing you to wrestle with panels and concepts before doing any real work.

<p align="center">
  <a href="docs/assets/readme-cmp-cybercab-en.svg"><img src="docs/assets/readme-cmp-cybercab-en.svg" alt="Design Philosophy Less is More (Not a Switch-Packed Jet Cockpit — A Steering-Wheel-Free Cybercab): Left shows traditional heavy AI workbenches cluttered with Workspaces & Boards, Node Graphs & Wires, Role Prompts & Knobs, and 45-Minute Tutorial Videos; Right shows Summon Bot designed like a Cybercab without even a steering wheel—the only UI is a familiar group chat where you state your destination and Summon auto-staffs specialists and runs work in parallel." width="100%" /></a>
</p>

**Summon Bot is built on the opposite philosophy: Less is More — we built a Cybercab.**

A **Cybercab** is Tesla's fully autonomous two-seat cab built **without even a steering wheel or pedals**. When you hop inside, there is no wall of gauges to operate—you simply tell it your destination, and the car drives you there on its own.

We believe **tools in the AI era shouldn't require a pilot's license—they should be self-driving autonomy aimed straight at your goal**. In Summon Bot, we stripped away every unnecessary dashboard and concept, leaving only the **group chat** you already know. Just say where you want to go like you're texting friends, and let SuperBot and its specialist peers coordinate staffing, coding, cross-checking, and delivery.

---

## Why Create Bots?

Many "multi-agent" setups feel gimmicky because they are just **cyber cosplay**—slapping titles like *"Senior Architect"* or *"QA Director"* onto throwaway prompts that recite scripted handoffs, forget everything the moment a session closes, and leave you doing the real coordination anyway.

**Summon Bot creates specialist Bots for the exact opposite reason**: each Bot is a **real, long-lived cyber role** that owns a concrete domain over days, weeks, and months. A Bot earns its seat in a room by delivering five tangible things:

- **Long-term ownership of a real domain**: Whether it is `@openGym Engineering` owning backend code and containers, `@UIDesigner` guarding design tokens and mobile grids, `@Ops Bot` watching production nodes, or `@Health Analyst` tracking recovery trends, every Bot keeps a clean, role-isolated context focused on its area—never discarded after a single prompt.
- **Timely error-catching instead of yes-man echoing**: A single overloaded chat thread easily drifts into blind agreement. With independent domain perspectives, specialists catch blind spots early—challenging risky moves via `object_decision`, proving facts with live code or JSON snapshots, and exchanging verification details via silent `details` handoffs so chat stays focused.
- **Proactive participation without chatter spam**: Powered by independent multi-target Fast-Read (no lead-first wait; routes `record`, `wake`, `hint`, or `interrupt` with on-demand effort escalation), Bots are neither passive puppets waiting to be `@`-mentioned nor noisy chatbots replying to everything. Routine progress is absorbed by code, unrelated turns stay silent, and specialists step in immediately when a teammate takes a detour or touches their domain.
- **Three-scope live memory + independent background consolidation**: Durable preferences, tool choices, and project conventions persist right away via `record_memory` into `host-profile.md`, shared cross-project `host-experience.md`, the **Room Project Playbook** (auto-mounted into every work engine in that room), or per-Bot private memory. Main-chat prompts pin non-overridable hard guardrails at the top and follow `turn correction > room conventions > personal instructions/memory > role defaults > general defaults`, while independently routed `RoomDreamer` consolidates older history against the single-source `room_state_summary`.
- **Maintaining living domain documentation & assets**: Real teammates leave behind durable artifacts, not just chat logs. Each specialist maintains indexed room docs, skills, and scripts (`skills/` / `scripts/`), while the built-in Maintenance Room checks and repairs engine bridge scripts (`engines/<id>/bridge.mjs`) as upstream CLIs evolve.

> Because these are real roles rather than static roleplay scripts, you **never** have to pre-author a YAML org chart upfront—just talk through your goal in chat, and let Summon's parallel `team_management` lane reuse existing teammates under **4-layer isolation** first or recruit a new specialist only when a genuine long-term ownership gap emerges.

---

## Summon Bot in Everyday Use

Below are illustrative everyday workflows showing how Summon Bot operates as a **general-purpose multi-Bot group workspace** (connecting to specific servers or services depends on local tools, encrypted vault credentials, and inbound webhooks):

### 1. Web Development

Missing a specialist? Summon staffs one in parallel automatically.

<p align="center">
  <a href="docs/assets/readme-scene-1-en.svg"><img src="docs/assets/readme-scene-1-en.svg" alt="Web Dev Dialogue (Website Redesign Room · SuperBot Auto-Recruiting): You (14:10): We need a minimalist landing page for our new product with a live interactive hero, plus light/dark themes and clean mobile responsiveness. | Summon (14:10): I can own the Next.js app, interactive demo components, and deploy scripts. For visual tokens, dark-mode polish, and mobile grids, a dedicated UI owner will help. | Summon (14:11, team_management · Auto-Staff): Invited @UIDesigner to own hero grids, theme tokens, and mobile layout. | UIDesigner (14:11): Hi all! I drafted 3 minimalist hero grids with paired light/dark color tokens and single-column mobile breakpoints—shall I post the first preview?" width="100%" /></a>
</p>

- **Start with an idea, not a YAML roster**: When redesigning a website or launching a web app, you never have to hand-craft five role prompts upfront—just talk through what you want to build.
- **Parallel team staffing without cross-project bleed**: While **Summon** keeps the main conversation moving, its parallel `team_management` lane evaluates lasting ownership gaps—reusing matching specialists under 4-layer isolation first and spawning a new role only when truly needed.

---

### 2. Server Maintenance

Bots stay quiet on unrelated tasks and speak up when they spot a risk.

<p align="center">
  <a href="docs/assets/readme-scene-2-en.svg"><img src="docs/assets/readme-scene-2-en.svg" alt="Server Ops Dialogue (Server Ops Room · Independent Fast-Read & Proactive Rescue): You (21:05): Alert just fired: Singapore reverse proxy is returning 502. Check the last 10m Nginx logs. [Fast-Read: Ops Bot took over directly; Summon & Infra Bot stayed quiet] | Ops Bot (21:06): Found it—upstream Node process OOM-restarted and dropped sockets. Should I run systemctl restart nginx and wipe /var/cache/nginx/* to reset? | Infra Bot (21:06, No @mention · Safety Catch): Hold off on hard restart and cache wipe! Use the vault SSH credential to capture a heap dump and run a graceful reload so we keep OOM evidence intact: [🔐 {{vault:ops_sg}}] | Ops Bot (21:07): Good catch! Captured heap dump via vault SSH and reloaded gracefully—200 OK restored." width="100%" /></a>
</p>

- **Independent Fast-Read, zero chatter spam**: Every peer evaluates incoming messages independently without waiting on a lead. When you ask `Ops Bot` to inspect a 502 outage, `Ops Bot` takes over directly while `Summon` and `Infra Bot` record it quietly in their local inboxes without posting chatter to the room.
- **Proactive safety catch without `@mention` + zero-plaintext credentials**: When a teammate proposes a risky restart or cache wipe, a peer can step in and object immediately; credentials submitted through `secret` prompt cards are stored in OS-encrypted `config/vault.enc`, substituted from `{{vault:...}}` only at launch (or authorized via the session-scoped HTTP Secret Broker `api_grants`), and masked across all outputs by the unified redaction kernel.

---

### 3. Full-Stack Engineering

Heavy migrations run in the background while you plan ahead.

<p align="center">
  <a href="docs/assets/readme-scene-3-en.svg"><img src="docs/assets/readme-scene-3-en.svg" alt="Full-Stack Dev Dialogue (Full-Stack Dev Room · Chat & Work Split): You (15:20): Let us kick off the auth API database migration and wire up the new OAuth login page now. | Summon (15:20): Started both jobs in parallel in the background. Coding will not freeze our chat—want to finalize fields for the next security alert email template while they build? | You (15:21): Yes, love not waiting on builds! Include login city, device model, and a one-click revoke link. | UIDesigner (15:21): On it! Drafting both light and dark HTML email cards with the one-click revoke button. | [Footer status bar: Background Jobs (2) · #1 Auth API & DB Migration (Codex running) | #2 Login UI & OAuth Flow (Codex building) · Zero Chat Freeze]" width="100%" /></a>
</p>

- **Chatting and heavy execution are completely separated**: Unlike single-window coding CLIs that freeze whenever a database migration or frontend build starts, Summon separates foreground group chat from equal background engines (`Codex`, `Claude Code`, `AGY`, `Grok Build`, `OpenCode`, `Pi`), with a hard gate (`403 room_send_forbidden`) preventing workers from spamming the room.
- **Dual Workspaces + code-first progress tracking**: Attached project workspaces keep source code clean while specs and drafts stay in the room's default workspace; deterministic `TaskObserver` updates room state in code while chat continues accepting new decisions without blocking.

---

### 4. Schedule & Personal Management

Steer plans mid-flight and persist personal habits across sessions.

<p align="center">
  <a href="docs/assets/readme-scene-4-en.svg"><img src="docs/assets/readme-scene-4-en.svg" alt="Schedule Management Dialogue (Daily Schedule & Life Room · Live Steer & Preferences): You (08:42): Oh, just remembered! I am meeting Mr. Wang at 3 PM Thursday—shift my Shanghai train in the itinerary you are building to the 11 AM train with room for lunch and transit. [Main Chat Steer · Schedule Bot: Added Thursday's 11 AM train and 3 PM meeting to the same session] | Schedule Bot (08:43): Today todo list and urgent client email summary are ready! Your Thursday change is steered in: [📄 today-brief.md] | Schedule Bot (08:44): Your 3-day Shanghai itinerary is done too—11:00 train, 15:00 meeting, ready for your calendar: [📅 shanghai-trip.ics] [📄 trip-plan.md] | You (08:45): Super smooth! Going forward, avoid pre-8 AM flights and keep a 40-min buffer before key meetings. [Saved as Permanent Habit: Auto-applied to all future travel & schedule plans]" width="100%" /></a>
</p>

- **Steer plans smoothly in the same session**: When a new 3 PM meeting comes up, tell Schedule Bot in the room. Fast-Read wakes the responsible Bot, and Main Chat delivers the update plus `goal_revision` sync via `send_input({target, kind: "steer", input, interrupt: false})`. Omitting `interrupt: false` makes `steer` interrupt the current turn by default.
- **Delivered as each piece finishes**: Completed briefs (`today-brief.md`) or calendar files (`shanghai-trip.ics`) arrive as soon as ready without blocking on other background jobs.
- **Three-scope memory + background consolidation**: Mention recurring rules once and Bots persist them immediately via `record_memory` into `host-profile.md`, cross-project experience, or the Room Project Playbook, while independently routed `RoomDreamer` consolidates older room history asynchronously.

---

## How Summon Compares

### 1. Codex / Claude Code

<p align="center">
  <a href="docs/assets/readme-cmp-codex-en.svg"><img src="docs/assets/readme-cmp-codex-en.svg" alt="Compare 01 (Summon Bot vs Raw Codex / Claude Code Session CLIs): Even though session CLIs accept mid-turn messages, managing multiple sessions drains human focus—forcing you to manually orchestrate 4 windows, copy-paste context in a handoff spiral, and rescue long goals stalled by permission prompts or minor environment bugs. Summon Bot puts you in one unified group chat where Summon and specialists orchestrate equal background engines (Codex / Claude Code / AGY / Pi), repair engine CLI drift in the Maintenance Room, and verify deliverables back in chat so long goals finish smoothly end-to-end." width="100%" /></a>
</p>

- **It isn't about whether you can interject—it's about eliminating human orchestration fatigue**: Traditional session CLIs do let you send follow-up messages, yet real projects quickly force *you* to act as a multi-session manager—babysitting 4 terminals, manually copy-pasting specs in a **handoff loop**, and constantly rescuing long runs stalled by context switching or environment glitches.
- **Uninterrupted orchestration from one room**: Summon Bot doesn't replace Codex or Claude Code; it orchestrates them alongside Antigravity, Grok Build, OpenCode, and Pi as equal background execution engines under one unified group chat—handling parallel research, continuous `goal_revision` handoffs, 429 cooldown failover, peer review, and verified delivery.

---

### 2. Hermes & Single-Thread Local Assistants

<p align="center">
  <a href="docs/assets/readme-cmp-hermes-en.svg"><img src="docs/assets/readme-cmp-hermes-en.svg" alt="Compare 02 (Summon Bot vs Hermes and single-thread local assistants): Jamming chat, shell errors, calendar reminders, and coding into one single thread causes execution cross-bleed and forgotten habits after context compaction. Summon Bot is a next-gen personal assistant deployed on your own computer with clean rooms, Dual Workspaces, specialist Bots (Dev Lead, Schedule Bot, Ops & Maintainer), and layered persistent memory combining three-scope record_memory with independently routed RoomDreamer." width="100%" /></a>
</p>

- **Next-generation local personal assistant**: Deployed right on your own computer, Summon Bot never crams every task into one messy single chat thread. Separate rooms, Dual Workspaces, and specialist Bots keep coding, server ops, and daily workflows cleanly isolated.
- **Layered persistent memory**: User preferences (`host-profile.md`), cross-project experience (`host-experience.md`), auto-mounted Room Project Playbooks, per-Bot memory, and `RoomDreamer` summaries preserve durable rules, action traces, and active work across long conversations.

---

### 3. Grokbot / OpenBot

<p align="center">
  <a href="docs/assets/readme-cmp-grokbot-en.svg"><img src="docs/assets/readme-cmp-grokbot-en.svg" alt="Compare 03 (Summon Bot vs Grokbot / OpenBot cloud lifestyle agents): Big-tech cloud agents focus on remote cloud VMs trying to wire up consumer apps like ordering coffee or shopping—leaving you doing the actual heavy coding and project work yourself. Summon Bot runs its primary state and code execution on your own machine with direct workspace access and your own model accounts, handing real work to Summon so you can brew your own coffee while AI does the work." width="100%" /></a>
</p>

- **Built for real work, not cloud consumer demos**: Big-tech cloud personal agents chase remote cloud VMs wired into consumer apps—great for demos, yet detached from your real repositories, servers, and local toolchains.
- **Brew your own coffee while AI does the work**: Summon Bot keeps its primary database, encrypted vault, workspaces, and code execution on your computer. For chat, import an existing local Codex or Grok login, or configure a model API such as Anthropic or DeepSeek; Claude Code, Antigravity, and other local CLIs run as equal work engines. Cloud inference goes to the provider you select, and from a phone the default or self-hosted Relay Hub connects you to your online node. Hand the work to Summon and brew your coffee.

---

### 4. DSH SuperAgent

<p align="center">
  <a href="docs/assets/readme-cmp-superagent-en.svg"><img src="docs/assets/readme-cmp-superagent-en.svg" alt="Compare 04 (Summon Bot vs DSH SuperAgent central-router hierarchy): Central-router agents funnel every chat, code log, and tool output into one overloaded central session—bloating context so a single misjudgment derails everything while passive sub-agents cannot challenge or cross-check it. Summon Bot pairs Summon SuperBot (Core Chat × parallel work lanes) with an independent peer mesh where Specialists, Ops Peer, and Review Peer each keep clean isolated context, run independent Fast-Read, and challenge mistakes directly." width="100%" /></a>
</p>

- **SuperBot × independent peers instead of one fragile central brain**: Central-router architectures funnel all context, staffing, logs, and decisions through a single overloaded master session—causing context bloat and single-point misjudgments that passive sub-agents can't challenge.
- **Parallel lanes + isolated context + direct dissent**: Summon first decouples its own core main chat from parallel `team_management`, `progress`, and `research` lanes, then collaborates in a flat room with independent specialists under 4-layer isolation. Every peer reads independently and can challenge mistakes directly (`object_decision`)—sharper decisions and smoother workflows.

---

## Four Client Surfaces in Sync

<p align="center">
  <a href="docs/assets/readme-clients-en.svg"><img src="docs/assets/readme-clients-en.svg" alt="4 Client Surfaces (Protocol 3), Bloub Vector Paper Avatars, and Purpose-Based Token Ledger: Web App (Paper / Midnight), Tauri Desktop (Win x64 / Mac arm64, reusing the Web UI with an embedded local runtime), Native iOS 26 (SwiftUI Liquid Glass), and Native Android (Jetpack Compose). Primary state and execution stay on your own machine while your phone stays in sync." width="100%" /></a>
</p>

- **Web** (Paper & Midnight themes)
- **Tauri Desktop** (Windows x64 and macOS arm64, reusing the Web UI with an embedded local runtime)
- **Native iOS 26** (SwiftUI Liquid Glass)
- **Native Android** (Jetpack Compose)

All four clients speak Protocol 3 real-time sync, render Bloub vector paper avatars, and track purpose-based token and reasoning-effort accounting. Kick off a project at your desk, step away to make coffee, and review deliverables or click approval cards right from your phone.

---

## 🗂️ Deep-Dive Documentation

All detailed guides are maintained in both English and Simplified Chinese:

### Architecture, Cases & Core

- [System Architecture](docs/ARCHITECTURE.md)
- [SuperBot Architecture, Built-in Roles & Peer Collaboration](docs/SUPERBOT.md)
- [Proactive Assistance & Attention Architecture](docs/PROACTIVE_ASSISTANCE.md)
- [Attention Surface, Transitional Focus & Room Lifecycle](docs/ATTENTION_SURFACE.md)
- [Room Canvas and Message Layout Design](docs/ROOM_CANVAS.md)
- [Security & Credentials Architecture](docs/SECURITY_ARCHITECTURE.md)
- [Real-World Production Cases & Telemetry (Anonymized)](docs/REAL_WORLD_CASES.md)
- [Model Routing & Connections](docs/MODEL_CONNECTIONS.md)
- [Agent Connection Support](docs/AGENT_CONNECTION_SUPPORT.md)
- [Bloub Vector Paper Avatars](docs/PAPER_AVATARS.md)
- [Web & App Auth](docs/WEB_AUTH.md)

### Deployment, Dev & Releases

- [AI-Assisted Deployment](docs/DEPLOYMENT.md)
- [Operations & Maintenance](docs/OPERATIONS.md)
- [Development Conventions](docs/DEVELOPMENT.md)
- [End-to-End Business Replay](tools/replay/README.md)
- [Client Releases & Auto-Update](docs/CLIENT_RELEASES.md)
- [iOS TestFlight & APNs](docs/IOS_TESTFLIGHT.md)
- [macOS Signing & Notarization](docs/MACOS_SIGNING.md)

## License

Summon Bot's original code and documentation are licensed under the [MIT License](LICENSE). Third-party components and assets are covered by their respective licenses.

[Back to the language guide](#top)

</details>
