<div align="center">

<img src="web/frontend/icons/icon-192.png" alt="Summon Bot" width="88" />

# Summon Bot

**部署在你电脑上的新一代多 Bot 群聊助理**：告别单对话混乱与人肉多会话编排，让一群会分工、会纠错、会记事的 AI Bot 替你把活干完，把时间留给自己冲咖啡。

**A Next-Gen Local Multi-Bot Group Assistant** · Beyond single-thread chaos and manual session juggling — a team of AI Bots that divide work, cross-check, and remember for you, leaving you time to brew your own coffee.

![Group Chat](https://img.shields.io/badge/Workflow-Multi--Bot_Group_Chat-477A54?style=flat-square)
![Auto Team](https://img.shields.io/badge/EggBot-Auto_Role_Spawning-A87932?style=flat-square)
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
    <img src="docs/assets/readme-guide-zh.svg" alt="主控 Bot 导览：概念流程导览、真实生产案例、日常场景与竞品对比" width="100%" />
  </picture>
</summary>

*点开下方配图，可按原尺寸阅读图中文字。下方三联图为概念流程导览，真实常驻主机上的生产协作轨迹见[真实运行案例与实测指标](docs/REAL_WORLD_CASES.zh-CN.md)。*

<p align="center">
  <a href="docs/assets/readme-story-1-zh.svg"><img src="docs/assets/readme-story-1-zh.svg" alt="Summon Bot 流程导览（1 / 3）：00 阅读导览指出 Summon 的 Bot 不是套头衔的赛博 Cosplay，而是长期负责一个领域的真实感赛博岗位（主动参与、及时纠错、沉淀记忆、维护专业文档），背后由 ① 快读层（默认关闭思考、可按需配置 · 路由 quiet/main 与运行中协同提示）、② 群主对话（本例采用深度思考，扁平同伴协作）、③ 后台执行（Codex/Pi·多路并行）三层解耦支撑；随后演示《雾港远征》中 01 EggBot 旁听发现长期岗位缺口并引入 @关卡策划。" width="100%" /></a><br/>
  <a href="docs/assets/readme-story-2-zh.svg"><img src="docs/assets/readme-story-2-zh.svg" alt="Summon Bot 流程导览（2 / 3）：02 ① 快读层（默认 thinking: off）实现无关消息当场 quiet 静默记入 Bot 独立收件箱不刷群，并在策划想重下 FFmpeg 时由工程专员免 @ 分享本机路径与技能；03 ② 群主对话与 ③ 后台执行会话双层分离，后台并行跑 CLI 与战报 HTML 两路 Codex，平台硬门禁（403 room_send_forbidden）禁止执行器刷群，前台照常聊雪原章；04 随口补充 0 字节 blank.png 与前后两列时，快读唤醒主控，主对话用 send_input({target, kind: 'steer', input, interrupt: false}) 将补充交给支持追加输入的同一 Codex 会话，引擎异常由系统维护群主控修复桥接脚本。" width="100%" /></a><br/>
  <a href="docs/assets/readme-story-3-zh.svg"><img src="docs/assets/readme-story-3-zh.svg" alt="Summon Bot 流程导览（3 / 3）：05 先好的先交（10:06 report.json、10:07 report.html 引用原提问）、稳定主线加显式前缀缓存断点、实时 save_file 写入 host-profile/共享知识库/Bot 私有记忆，后台 RoomDreamer 整理历史时以未结案任务和在途会话为参照；06 按用途为快读、主对话与独立执行分层配模型与思考档，usage.sqlite 独立记账并统计缓存命中率。" width="100%" /></a>
</p>

---

## 真实生产案例实录（脱敏）

相比概念演示，以下两个长期跑在作者常驻主机上的真实生产案例更能说明 Summon Bot 的实际协作深度（已对服务器 IP、个人健康数值、具体地址与本地路径脱敏，完整时间线与代码入口见[真实运行案例与实测指标](docs/REAL_WORLD_CASES.zh-CN.md)）：

### 1. 健身与健康管理（openGym 端到端上线）

- **极低人工介入完成全栈上线**：用户只发了 **1 句开场需求**（整合自托管 openGym 云端容器、手机前端与快捷指令数据上报），全程再补 **3 句极短补充/拍板 + 点 2 次交互卡片**，约 **40 分钟**内完成了勘察、后端改版部署、独立复核、源码进 Git、入站 Webhook 跑通与 **4 篇**长期共享知识文档沉淀。
- **后台调度与零刷屏降噪**：系统自动调度了 **49 个工作会话**，跨 **4 种引擎**（`exec` 44、`pi` 2、`codex` 2、`opencode` 1）。43 条 Bot 消息中有 **22 条（51%）为纯 `details` 静默内部交接**，前台不刷屏打扰用户。
- **真实的同伴互相纠错**：EggBot 先复用团队已有对口专员而非重复建人；三路只读勘察中，工程专员静默纠正主控任务卡误判（实测无独立 DB、线上为文件落盘）并叫停重复侦察，主控反手用实测 JSON 纠正分析师对体重记录停更的误读，分析师复核后当场撤回原结论并写明字段错因。

### 2. 车载行程自动播报（TeslaMate 长期常驻）

- **按事务建专用群与平滑演进**：EggBot 独立派生「TeslaMate 行程通知」群隔离高频通知；累计 **131 个会话**（跨 `exec` / `agy` / `codex` / `pi`）将早期临时接收脚本演进为正式入站 Webhook，并由主控在工位内部静默结案了一次旁路哨兵误报。
- **习惯与地点记忆跨天生效**：用户交代一次常去地点别称与“仅播报行程与掉线告警”的偏好后，后续多天真实开车触发 Webhook 时自动把坐标译成熟悉地点并输出极简口语总结。

### 3. 本机账本实测样本（单机透明口径）

来自同一常驻主机 `usage.sqlite`（2026-11-27 ～ 2026-12-02 11:30 UTC+8，4,118 条含完整缓存字段的成功调用，跨 `0.7.x` 多版；注：作者单机自述，公开仓不含原始账本）：全部用途加权输入缓存命中率 **92.19%**（群主对话 **92.71%**、Pi 工作会话 **91.68%**、快读 **51.79%**）；516 次快读调用中位耗时 **1.16 秒**、P95 **11.43 秒**（仅统计快读模型耗时，取决于所配模型与供应商延迟）。详情见[真实运行案例与实测指标](docs/REAL_WORLD_CASES.zh-CN.md#本机用量与缓存实测样本)。

---

## 快速安装与上手

- **直接下载安装包**：从 [GitHub Releases](https://github.com/buyun00/Summon-Bot/releases) 获取 Windows（x64）或 macOS（Apple Silicon）桌面端安装包，以及 Android APK；iOS 可加入 [TestFlight](https://testflight.apple.com/join/quWXakuV)。
- **开箱自动初始化**：桌面端内嵌本机运行时（本机入口 `http://127.0.0.1:8787`），新电脑首次安装自动将数据存放在系统用户目录（Windows：`%APPDATA%\Relay\data`，macOS：`~/Library/Application Support/Relay/data`）；如需自定义数据目录或默认中转 Hub，可在本地 `.env`（参考 [.env.example](.env.example)）中设置 `SUMMON_DATA_ROOT` 与 `SUMMON_HUB_URL`。
- **一步接通启用**：打开客户端后配置至少一个聊天模型（支持 Codex/Grok 订阅导入，以及 OpenAI、Anthropic、DeepSeek、OpenRouter 或兼容接口）即可直接进入维护群；本机已装工具（内置支持 Codex、Claude Code、Antigravity、Grok Build、OpenCode 与进程内 Pi，以及高信号本机 CLI 轻感知）后台平等自动发现，无需预设主引擎。

---

## Less is More：从驾驶舱到 Cybercab

打开市面上许多 AI 工作台或协同工具的教学视频，往往第一件事就是先花半小时学习它们发明的新概念：什么是“工作区”、什么是“看板流转”、什么是“节点连线图”、怎么调配一堆角色参数……整个软件像把一台**满墙仪表盘的飞机驾驶舱**搬到了你面前，还没开始干正事，人先要和复杂的面板与概念斗智斗勇。

<p align="center">
  <a href="docs/assets/readme-cmp-cybercab-zh.svg"><img src="docs/assets/readme-cmp-cybercab-zh.svg" alt="设计哲学 Less is More（不是满墙仪表的飞机驾驶舱，而是连方向盘都没有的 Cybercab）：左侧传统重型 AI 工作台堆满工作区与看板概念、节点连线流程图、角色 Prompt 旋钮和 45 分钟入门教学视频，让人坐在满墙仪表的驾驶舱里手忙脚乱；右侧 Summon Bot 像坐进连方向盘都没有的 Cybercab，唯一界面就是最熟悉的干净群聊，说出目的地直接自动驾驶出发。" width="100%" /></a>
</p>

**Summon Bot 的设计哲学恰恰相反：Less is More —— 我们做的是 Cybercab。**

**Cybercab** 是特斯拉推出的**连方向盘、油门和刹车踏板都没有的全自动驾驶专车**。你拉开车门坐进去，面前没有任何需要你去操控的复杂仪表盘，你只需要告诉它**你想去哪里**，车子就会自己带你抵达。

我们认为，**AI 时代的工具不应该再是让人考飞行员执照的复杂仪器，而应该是一辆直指目标的自动驾驶座舱**。在 Summon Bot 里，我们砍掉了一切多余的面板与概念，只留下你每天都在用的**群聊窗口**——你只管像平时聊天一样说出目的地，剩下的组队、分工、写代码、纠错和交付，都在群聊与后台执行链路里推进。

---

## 为什么要创建 Bot？

很多“多 Agent”工具让人觉得鸡肋，是因为它们本质上只是**赛博 Cosplay**——给同一个大模型硬套上“资深架构师”“测试总监”之类的角色提示词，按预设剧本轮流寒暄两句，会话一关全部失忆，最后干活和串上下文的还是你自己。

**Summon Bot 创建专职 Bot 的出发点完全不同**：我们不是在演职场过家家，而是在为你组建一群**真正长时间负责一个领域的真实感赛博岗位**。一个岗位值不值得单独建 Bot，只看五件实在的事：

- **长期盯死一个领域，而不是用完即丢**：无论是负责项目代码与容器的 `@openGym 工程维护`、把关视觉规范的 `@前端视觉`、守着线上节点的 `@运维工程师`，还是长期跟踪恢复指标的 `@健康与训练分析师`，每位 Bot 都拥有独立、干净、不被其他杂事污染的领域上下文，跨天跨周持续对这一摊事负责。
- **独立视角及时纠错，而不是一味顺着你说**：单对话大模型最容易越聊越顺从、陪着你一起掉进盲区；但在 Summon 群里，不同岗位各自守着自己的边界——工程专员能用实测代码推翻主控的错误假设，主控能用实测数据反证分析师的误读，同伴间的审活与对账通过静默 `details` 在幕后完成，不刷屏却把关到位。
- **该出手时主动参与，无关时静默不抢话**：依托默认关闭思考（可按需配置）的快读旁听层（输出 `quiet`/`main` 路由，并支持运行中协同提示/新群命名），Bot 既不是必须手动 `@` 才动一下的提线木偶，也不是每句话都要插嘴刷屏的复读机——无关讨论自动安静旁听，触及自身领域或发现队友走弯路时再切入主对话接手或救场。
- **当轮写盘 + 后台整理的持续记忆**：你在群里拍板的偏好红线、工具取向与排障结论，主对话当轮即可实时写入用户画像（`host-profile.md`）、Bot 与工作工具共同直读的活经验（`host-experience.md`）、Bot 文件夹私有记忆（`bots/<id>/.local/memory/`）或跨群共享知识库（`knowledge/`）。主对话系统提示置顶不可突破的硬边界，规则遵循“本轮明确纠正 > 本群约定 > 个人指令/记忆 > 角色默认 > 通用默认”；同时后台 `RoomDreamer` 在群空闲或高水位时整理四区活体群摘要并增量沉淀经验，整理提示以未完成任务和在途会话为参照。
- **长期维护本领域的专业文档与资产**：真实岗位的价值不止于聊天，更在于把零散讨论沉淀成可复用的活资产——接口规范、运维排障手册、个人技能脚本（`skills/` / `scripts/`），以及系统维护群里对工作引擎桥接脚本（`engines/<id>/bridge.mjs`）的自检与热修复，越用越像一支磨合已久的真团队。

> 也正因为每个 Bot 都是真实岗位而非固定剧本，你**不需要**开局手写一堆繁琐的角色模板——只管在群里聊目标，EggBot 会优先从已有团队目录中复用对口成员，真正出现长期职责缺口时才自动招进新专员。

---

## Summon Bot 的日常使用场景

以下展示 Summon Bot 作为**通用多 Bot 群聊工作台**的几类常见用法（配图为流程示意，实际对接外部服务器或个人服务取决于本机工具、凭据保险箱与入站 Webhook 配置）：

### 1. 网页开发

缺什么专员，群里会自动招什么人。

<p align="center">
  <a href="docs/assets/readme-scene-1-zh.svg"><img src="docs/assets/readme-scene-1-zh.svg" alt="网页开发对话示意（官网改版项目群 · 自动招人组队）：你（14:10）：我们要给新产品做一个极简官网，首屏要有实时交互演示，顺带把亮暗双主题和移动端适配也一起做好。｜主控 Bot（14:10）：没问题，Next.js 框架、交互演示组件和部署脚本由我负责。不过视觉规范、亮暗配色 Token 和响应式细节，最好有位专职前端视觉长期把关。｜EggBot（14:11，自动发现职责缺口）：已邀请新成员 @前端视觉 入群，专门负责首屏栅格、亮暗主题与移动端排版。｜前端视觉（14:11）：大家好！我已按极简纸感风格拟好了 3 套首屏栅格与亮暗配色 Token，同步照顾了手机端单列折叠，先发一版给大家定方向？" width="100%" /></a>
</p>

- **不用开局配齐角色模板**：做官网改版、产品原型或内部系统时，不需要一上来就写完整 PRD 或手动创建四五个角色提示词，像日常讨论一样提出方向即可。
- **EggBot 旁听自动建制**：潜伏在群里的 **EggBot** 会持续跟踪项目进展。优先跨群复用已有对口成员；一旦出现长期职责缺口，自动孵化对应专员拉进群并交接背景。

---

### 2. 服务器维护

平时安静旁听不刷屏，关键时刻免 `@` 主动拦住风险。

<p align="center">
  <a href="docs/assets/readme-scene-2-zh.svg"><img src="docs/assets/readme-scene-2-zh.svg" alt="服务器维护对话示意（线上服务运维群 · 静默旁听与免 @ 救场）：你（21:05）：刚收到告警，新加坡节点反向代理报 502 了，先帮我查下最近 10 分钟的 Nginx 错误日志。［快读分流：运维专员已「收到」接手；主控 Bot 与 EggBot 判为 quiet 保持静默］｜运维专员（21:06）：定位到了，上游 Node 进程 OOM 重启导致连接断开。我先执行 systemctl restart nginx 并清掉 /var/cache/nginx 缓存目录？｜架构专员（21:06，未被 @ · 主动拦住风险）：先别硬重启和删全量缓存！用保险箱凭据先导出一份堆快照再平滑 reload，保住现场：［🔐 {{vault:ops_sg}}］｜运维专员（21:07）：幸好拦住了！已用保险箱凭据导出堆快照并平滑 reload，服务恢复 200，正在排查泄漏点。" width="100%" /></a>
</p>

- **无关成员自动静默，绝不抢话刷屏**：每条消息先经默认关闭思考的快读层分流。当你让运维专员排查 502 告警时，接手成员在原消息下给出「收到」确认，无关成员在各自收件箱内判为 `quiet` 保持静默，不向群里刷屏。
- **发现隐患免 `@` 主动救场 + 受保护路径凭据不进上下文**：架构或安全专员旁听到高风险操作时可主动介入劝阻；经隐私输入窗（`secret` 卡片）收集的密码与密钥保存在本机保险箱，命令中通过 `{{vault:...}}` 占位符在执行前注入并在回显中脱敏，不经聊天正文或模型上下文传递。

---

### 3. 全栈开发

后台多路跑代码和迁移，前台照常继续聊下一模块。

<p align="center">
  <a href="docs/assets/readme-scene-3-zh.svg"><img src="docs/assets/readme-scene-3-zh.svg" alt="全栈开发对话示意（全栈开发协作群 · 聊干双层分离）：你（15:20）：好，那现在开工把用户鉴权 API 迁移到新库，同时把前端登录页和 OAuth 回调联调跑通吧。｜主控 Bot（15:20）：收到，后端迁移脚本与前端登录页改造已拆成两路在后台并行开工。后台写代码不影响我们聊天，趁现在要不要先把下一阶段「安全通知邮件」的字段定了？｜你（15:21）：行，正好不用盯着编译干等！新设备登录提醒要带上登录城市、设备型号和一键下线链接。｜前端视觉（15:21）：明白！我这就把邮件卡片的亮暗两套 HTML 模板和一键安全按钮样式排出来。｜［底部状态条：执行过程（2）· #1 鉴权 API 与数据库迁移（Codex 运行中）｜ #2 登录页与 OAuth 联调（Codex 构建中）· 前台聊天不阻塞］" width="100%" /></a>
</p>

- **聊天层与执行层彻底解耦**：普通 AI 编程工具一旦开始跑数据库迁移或前端联调，整个聊天框就会卡住几分钟；在 Summon 群里，“陪你聊天的群主对话”和“在后台埋头干重活的 Codex / Claude Code / Pi 等执行会话”彼此独立，执行进程受硬门禁约束（`403 room_send_forbidden`）无法刷群。
- **前台聊天不被后台执行阻塞**：后台跑编译、容器重建或并发只读调查的同时，群里照常推进下一项决策；同一工作区的已识别写会话由执行器目录写锁排队协调。

---

### 4. 日程与个人事务管理

在途任务随时改道，长期偏好实时写入并跨天生效。

<p align="center">
  <a href="docs/assets/readme-scene-4-zh.svg"><img src="docs/assets/readme-scene-4-zh.svg" alt="日程管理对话示意（个人日程与事务群 · 在途改道与习惯落盘）：你（08:42）：对了，刚想起来！周四下午 3 点要和王总碰面，正在排的上海出差行程把虹桥高铁改成 11 点那班，午饭和路程时间留宽裕一点。［主对话 steer · 日程助理：周四改 11 点高铁并预留 15:00 会面（通过 send_input({target, kind: 'steer', input, interrupt: false}) 补充到同一排程会话）］｜日程助理（08:43）：今日待办与待回复客户邮件先整理好了，重点事项已标红；你刚改的高铁与会面已合入行程任务：［📄 today-brief.md］｜日程助理（08:44）：三天上海出差日程也排好了！已切到 11:00 高铁、预留 15:00 与王总会面，可直接导入日历：［📅 shanghai-trip.ics］［📄 trip-plan.md］｜你（08:45）：很顺手！以后我的出差安排默认避开早 8 点前的航班，重要会面前至少留 40 分钟缓冲。［长期习惯已落盘 · 后续每次排差旅与日程自动遵守］" width="100%" /></a>
</p>

- **在同一会话补充行程。** 临时多了一场下午 3 点的会面，直接告诉日程助理即可。快读唤醒负责 Bot 后，主对话可用 `send_input({target, kind: "steer", input, interrupt: false})` 把新要求交给支持追加输入的工作引擎。省略 `interrupt: false` 时，`steer` 默认会中断当前轮次。
- **多项事务先好先交**：先整理完的文档或 `.ics` 日历文件先交付，不因另一条后台任务还在跑而卡死。
- **个人偏好实时写入 + 后台兜底**：你交代的长期习惯可由主对话当轮写入 `host-profile.md` 或共享知识库，后台 `RoomDreamer` 也会在空闲后归纳未手动落盘的长期约定。

---

## 和其他 AI 工具相比，体验有何不同？

### 1. Codex / Claude Code

<p align="center">
  <a href="docs/assets/readme-cmp-codex-zh.svg"><img src="docs/assets/readme-cmp-codex-zh.svg" alt="对比 01（Summon Bot vs 传统 Session 式工具如 Codex / Claude Code）：传统 Session 工具虽可插话，但极度消耗人的多对话管理与编排精力——同时开 4 个会话极易陷入手动复制上下文的交接漩涡，且单个长目标常因权限弹窗或环境小 Bug 半路停摆；Summon Bot 由主控和专员在统一群聊里自动拆解并调度后台 Codex/Pi 等引擎稳跑、遇到引擎小报错由维护群自修，最终复测一次交付，让长目标完整高效地跑完。" width="100%" /></a>
</p>

- **解决的不是“能不能插话”，而是“谁来编排与兜底”**：传统 Session 式工具本身也能插话，但一旦任务变复杂，就需要人自己充当多会话编排器——同时盯几个窗口、手动来回贴上下文，极易陷入**多对话交接漩涡**，且一个长目标动辄因为中途切上下文或环境小故障半路中断。
- **群聊统一编排，长目标高效跑完**：Summon Bot 不是取代 Codex / Claude Code，而是把它们作为后台执行引擎交给群主控与专员统一编排。你只管在群里定目标与拍板，多路查证、写锁排队、429 配额冷却后续跑与结果复核由运行时和同伴协同兜底。

---

### 2. Hermes 等“龙虾类”单对话本地助手

<p align="center">
  <a href="docs/assets/readme-cmp-hermes-zh.svg"><img src="docs/assets/readme-cmp-hermes-zh.svg" alt="对比 02（Summon Bot vs Hermes 等龙虾类单对话本地助手）：单对话助手把聊天、命令执行、报错堆栈、日程和代码全挤在一个窗口里，导致意图混杂、执行混乱且长聊压缩后习惯经常遗忘；Summon Bot 作为部署在你电脑上的新一代个人助理 Agent，通过分群协作与专职 Bot 分工（研发主控、日程事务助理、运维与维护 Bot），并结合实时写盘与 RoomDreamer 沉淀个人习惯、群摘要与共享知识库。" width="100%" /></a>
</p>

- **新一代本地个人助理架构**：同样部署在你自己的电脑上，Summon Bot 不再把所有事情塞进唯一一个对话窗口里。按项目和事务分群、由不同专职 Bot 各司其职，避免单对话一锅烩带来的意图混杂与执行串台。
- **分工清晰的持久化记忆**：用户画像（`host-profile.md`）、Bot 私人记忆、共享知识库与 `RoomDreamer` 活体群摘要分层落盘，并在压缩时锚定未结案任务与在途会话。

---

### 3. Grokbot / OpenBot 等云端个人助手

<p align="center">
  <a href="docs/assets/readme-cmp-grokbot-zh.svg"><img src="docs/assets/readme-cmp-grokbot-zh.svg" alt="对比 03（Summon Bot vs Grokbot / OpenBot 等云端个人助手）：大厂个人 Agent 往往专注在云端虚拟机里尝试对接外卖点咖啡、购物社交等消费级应用，结果变成 AI 帮你点咖啡、真正的代码和重活还得你自己干；Summon Bot 的主数据库与代码执行运行在你自己的电脑上，直接读写本地仓库、调用本机工具并混搭已有模型订阅，把真正的活交给 Summon 完成——过上自己慢慢冲咖啡、让 AI 干活的生活。" width="100%" /></a>
</p>

- **专注把真正的活干完，而非云端炫技**：大厂云端个人 Agent 擅长在云端虚拟机里对接消费级应用生态，但很难深度接管你电脑上的真实项目、代码仓库与本地工具链。
- **自己冲咖啡，让 AI 干活。** Summon Bot 在你的电脑上保存主数据库，读写工作区并运行代码。聊天可导入本机已有的 Codex、Grok 登录，或配置 Anthropic、DeepSeek 等模型 API。Claude Code 可作为独立工作引擎。使用云端模型时，推理请求发给所选供应商。用手机远程查看时，默认或自建的中转 Hub 会连接你的在线节点。把能交给 AI 的活交给 Summon，给自己留点时间冲咖啡。

---

### 4. DSH SuperAgent

<p align="center">
  <a href="docs/assets/readme-cmp-superagent-zh.svg"><img src="docs/assets/readme-cmp-superagent-zh.svg" alt="对比 04（Summon Bot vs DSH SuperAgent 中心路由式 Agent）：中心路由式架构把需求、代码日志与工具回执全塞进单一中心主 Session 做唯一判断大脑，上下文混杂膨胀、一次误判全盘跑偏，且子 Agent 被动听令无法相互纠错；Summon Bot 采用扁平化同伴协作网络，主控 Bot、领域专员、运维专员与 EggBot 各自保持干净隔离的上下文，实时旁听并相互纠错，一群臭皮匠稳赢单个诸葛亮。" width="100%" /></a>
</p>

- **扁平化同伴管理，不赌单一对话的判断**：中心路由式 Agent 把所有信息和决策压在一个中心主 Session 上，上下文越积越杂、单点误判就会牵连全局，子 Agent 也只能被动听派单。
- **上下文隔离 + 相互纠错（一群臭皮匠顶几个诸葛亮）**：在 Summon 群里，每位 Bot 都拥有干净隔离的职责上下文与独立记忆，通过快读实时旁听群内动态、发现队友走弯路或数据误读时主动开口纠错，让判断更准确、协作流程更顺畅。

---

## 四端实时接力（Web / 桌面 / 原生移动）

<p align="center">
  <a href="docs/assets/readme-clients-zh.svg"><img src="docs/assets/readme-clients-zh.svg" alt="四端实时同步（Protocol 3）与 Bloub 纸片几何头像、按用途精细记账：涵盖普通网页（Paper / Midnight）、Tauri 桌面端（Win x64 / Mac arm64，复用正式网页并内嵌本机运行时）、iOS 26 原生客户端（SwiftUI Liquid Glass）与 Android 原生客户端（Jetpack Compose），核心业务数据与执行保存在本地电脑，出门拿手机随时查看进度或拍板。" width="100%" /></a>
</p>

- **普通网页**（Paper / Midnight 双主题）
- **Tauri 桌面端**（Windows x64、macOS arm64，复用正式网页并内嵌本机运行时）
- **iOS 26 原生客户端**（SwiftUI Liquid Glass）
- **Android 原生客户端**（Jetpack Compose）

四端统一支持 Protocol 3 实时同步、Bloub 纸片几何动画头像与按用途精细记账。电脑上开好工，出门冲杯咖啡、拿手机随时看成品或点交互卡拍板下一步。

---

## 🗂️ 深入了解与专项文档

如果你想了解背后的架构、真实案例、权限与部署细节，可以直接查看以下中英双语专项文档：

### 架构、实录与核心机制

- [系统总体架构](docs/ARCHITECTURE.zh-CN.md)
- [主动协作与后台注意场设计](docs/PROACTIVE_ASSISTANCE.zh-CN.md)
- [安全与凭据架构](docs/SECURITY_ARCHITECTURE.zh-CN.md)
- [真实运行案例与实测指标（脱敏）](docs/REAL_WORLD_CASES.zh-CN.md)
- [EggBot 与内置角色](docs/EGGBOT.zh-CN.md)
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
    <img src="docs/assets/readme-guide-en.svg" alt="Lead Bot’s guide to the walkthrough, real-world cases, everyday scenarios and comparisons" width="100%" />
  </picture>
</summary>

*Open an illustration below to read it at full size. The 3-part comic strip illustrates the core workflow conceptually; for anonymized production traces and measured host telemetry, see [Real-World Production Cases & Telemetry](docs/REAL_WORLD_CASES.md).*

<p align="center">
  <a href="docs/assets/readme-story-1-en.svg"><img src="docs/assets/readme-story-1-en.svg" alt="Summon Bot Walkthrough (1 / 3): 00 Why Create Bots clarifies that Summon Bots are not cyber cosplay slapping job titles onto throwaway prompts, but real long-term cyber roles owning a domain (catching mistakes early, joining proactively, compounding memory, and maintaining living domain docs), powered by 3 decoupled layers (① Fast-Read triage with thinking off by default, ② Main Room Chat with high thinking effort in this example, ③ Background Exec); then illustrates Mistport Expedition where 01 EggBot spots a balance ownership gap and brings in @LevelDesigner." width="100%" /></a><br/>
  <a href="docs/assets/readme-story-2-en.svg"><img src="docs/assets/readme-story-2-en.svg" alt="Summon Bot Walkthrough (2 / 3): 02 ① Fast-Read layer (thinking off by default) keeps unrelated turns quiet in each Bot's local inbox without spamming chat while Infra Bot proactively shares the host ffmpeg skill without @mention; 03 ② Main Room Chat and ③ Background Execution Sessions split so parallel Codex lanes run under code hard gate (403 room_send_forbidden) while chat plans Chapter 2; 04 Casual mid-build addendum wakes Lead Bot via Fast-Read, and Main Chat sends the addition to the same input-capable Codex session via send_input({target, kind: 'steer', input, interrupt: false}) while the Maintenance Lead fixes CLI bridge drift out-of-band." width="100%" /></a><br/>
  <a href="docs/assets/readme-story-3-en.svg"><img src="docs/assets/readme-story-3-en.svg" alt="Summon Bot Walkthrough (3 / 3): 05 Staged verified delivery (10:06 report.json, 10:07 report.html quoting the original request), stable trunk + explicit cache breakpoint, live save_file writes to host-profile, shared knowledge & Bot memory, and RoomDreamer consolidating older history with active tasks & sessions in view; 06 Purpose-based model routing assigns distinct models and thinking levels to Fast-Read, Main Chat, and Standalone Execution with usage.sqlite accounting and cache hit telemetry." width="100%" /></a>
</p>

---

## Real-World Production Cases (Anonymized)

Beyond illustrative scenarios, two real production workflows running on the author's always-on host show how Summon Bot handles end-to-end engineering and daily automation (server IPs, personal health metrics, addresses, and local paths are redacted; full timelines and code entrypoints are in [Real-World Production Cases & Telemetry](docs/REAL_WORLD_CASES.md)):

### 1. Fitness & Health Management (`openGym` End-to-End Rollout)

- **Minimal human touches, full-stack production rollout**: Starting from **1 opening prompt** (unifying a self-hosted `openGym` cloud container, mobile UI, and phone Shortcut uploads) plus **3 short follow-ups and 2 inline card clicks**, the team completed recon, backend patching, container rebuild & independent verification, Git commit, inbound webhook activation, and **4 living knowledge docs** in ~**40 minutes**.
- **Multi-engine execution & quiet foreground**: The runtime orchestrated **49 background sessions** across **4 engines** (`exec` 44, `pi` 2, `codex` 2, `opencode` 1). Out of 43 Bot messages, **22 (51%) were `details`-only silent internal handoffs**—keeping foreground chat clean.
- **Genuine peer cross-checking**: EggBot reused two existing specialists rather than creating duplicates; during parallel read-only recon, engineering silently corrected the lead's assumption about a database (proving live storage is file-backed) and halted a redundant probe, the lead cross-checked and caught an analyst misreading weight history, and the analyst explicitly retracted two earlier claims after inspecting the raw schema.

### 2. Automated Drive Summaries (`TeslaMate` Always-On Workflow)

- **Topic-isolated room & live evolution**: EggBot spawned a dedicated `TeslaMate Drive Notifications` room to keep ops chat clean; across **131 sessions** (`exec` / `agy` / `codex` / `pi`), the team migrated an ad-hoc listener to native inbound webhooks on a single user request and resolved a watchdog false-positive alert privately in-desk.
- **Persistent personal preferences & place aliases**: After the user stated recurring place aliases and a "summaries & outage alerts only" rule once, subsequent real drives triggered webhooks that translated coordinates into familiar place labels with brief natural-language summaries.

### 3. Measured Host Telemetry Sample

Aggregated from the same host's `usage.sqlite` (2026-11-27 to 2026-12-02 11:30 UTC+8, 4,118 succeeded calls with complete provider cache fields across `0.7.x` builds; self-reported single-host sample not bundled in the public repo): overall weighted input cache hit rate **92.19%** (room main chat **92.71%**, Pi work sessions **91.68%**, fast-read **51.79%**); median fast-read call latency across 516 succeeded calls was **1.16 s** (P95 **11.43 s**, fast-read calls only, provider-dependent). See [Measured Host Telemetry](docs/REAL_WORLD_CASES.md#measured-host-telemetry--prompt-cache-sample).

---

## Quick Start & Installation

- **Install a prebuilt client**: Download the standalone Windows (x64) or macOS (Apple Silicon) desktop installer or Android APK from [GitHub Releases](https://github.com/buyun00/Summon-Bot/releases), or join iOS via [TestFlight](https://testflight.apple.com/join/quWXakuV).
- **Zero manual path setup on fresh machines**: The desktop app embeds the local runtime (`http://127.0.0.1:8787`) and automatically stores data in your standard user profile directory (`%APPDATA%\Relay\data` on Windows, `~/Library/Application Support/Relay/data` on macOS). Custom data roots or default Relay Hub URLs can be configured via `.env` (see [.env.example](.env.example)).
- **Single-step onboarding**: Configure at least one chat model (Codex/Grok subscription import or OpenAI, Anthropic, DeepSeek, OpenRouter, or custom endpoints) to enter the workspace directly; installed local tools (built-in support for Codex, Claude Code, Antigravity, Grok Build, OpenCode, in-process Pi, plus lightweight local CLI discovery) are discovered equally in the background without locking in a primary work engine.

---

## Less is More: From Cockpit to Cybercab

Open a tutorial video for most AI workbenches today, and the first half hour is almost always spent studying the tool's own vocabulary: *what is a Workspace, how to maintain Kanban state columns, how to wire up node-graph workflows, how to tune five role prompt knobs...* The software feels like a **jet-engine cockpit** packed with switches and gauges, forcing you to wrestle with panels and concepts before doing any real work.

<p align="center">
  <a href="docs/assets/readme-cmp-cybercab-en.svg"><img src="docs/assets/readme-cmp-cybercab-en.svg" alt="Design Philosophy Less is More (Not a Switch-Packed Jet Cockpit — A Steering-Wheel-Free Cybercab): Left shows traditional heavy AI workbenches cluttered with Workspaces & Boards, Node Graphs & Wires, Role Prompts & Knobs, and 45-Minute Tutorial Videos; Right shows Summon Bot designed like a Cybercab without even a steering wheel—the only UI is a familiar group chat where you state your destination and self-drive there." width="100%" /></a>
</p>

**Summon Bot is built on the opposite philosophy: Less is More — we built a Cybercab.**

A **Cybercab** is Tesla's fully autonomous two-seat cab built **without even a steering wheel or pedals**. When you hop inside, there is no wall of gauges to operate—you simply tell it your destination, and the car drives you there on its own.

We believe **tools in the AI era shouldn't require a pilot's license—they should be self-driving autonomy aimed straight at your goal**. In Summon Bot, we stripped away every unnecessary dashboard and concept, leaving only the **group chat** you already know. Just say where you want to go like you're texting friends, and let the room coordinate recruiting, coding, cross-checking, and delivery.

---

## Why Create Bots?

Many "multi-agent" setups feel gimmicky because they are just **cyber cosplay**—slapping titles like *"Senior Architect"* or *"QA Director"* onto throwaway prompts that recite scripted handoffs, forget everything the moment a session closes, and leave you doing the real coordination anyway.

**Summon Bot creates specialist Bots for the exact opposite reason**: each Bot is a **real, long-lived cyber role** that owns a concrete domain over days, weeks, and months. A Bot earns its seat in a room by delivering five tangible things:

- **Long-term ownership of a real domain**: Whether it is `@openGym Engineering` owning backend code and containers, `@UIDesigner` guarding design tokens and mobile grids, `@Ops Bot` watching production nodes, or `@Health Analyst` tracking recovery trends, every Bot keeps a clean, role-isolated context focused on its area—never discarded after a single prompt.
- **Timely error-catching instead of yes-man echoing**: A single overloaded chat thread easily drifts into blind agreement. With independent domain perspectives, specialists catch blind spots early—correcting wrong assumptions with live code or JSON snapshots, and exchanging verification details via silent `details` handoffs so chat stays focused.
- **Proactive participation without chatter spam**: Powered by the Fast-Read triage layer (thinking off by default and configurable; outputs `quiet` or `main` plus active-run coordination hints and auto-titling), Bots are neither passive puppets waiting to be `@`-mentioned nor noisy chatbots replying to everything. They stay silent on unrelated turns and step into main chat when a teammate takes a detour or touches their domain.
- **Live persistence + background memory consolidation**: Conventions, tool preferences, and hard-won lessons can be persisted immediately into `host-profile.md`, the shared living experience file (`host-experience.md`, read directly by both Bots and work tools), per-Bot private memory (`bots/<id>/.local/memory/`), or shared `knowledge/`. Main-chat prompts pin non-overridable hard guardrails at the top and follow the priority order `turn correction > room conventions > personal instructions/memory > role defaults > general defaults`; in the background, `RoomDreamer` consolidates older room turns into a four-section summary and distills durable lessons while referencing open tasks and active sessions.
- **Maintaining living domain documentation & assets**: Real teammates leave behind durable artifacts, not just chat logs. Each specialist maintains runbooks, specs, skills, and scripts (`skills/` / `scripts/`), while the built-in Maintenance Room checks and repairs engine bridge scripts (`engines/<id>/bridge.mjs`) as upstream CLIs evolve.

> Because these are real roles rather than static roleplay scripts, you **never** have to pre-author a YAML org chart upfront—just talk through your goal in chat, and let EggBot reuse existing teammates first or recruit a new specialist only when a genuine long-term ownership gap emerges.

---

## Summon Bot in Everyday Use

Below are illustrative everyday workflows showing how Summon Bot operates as a **general-purpose multi-Bot group workspace** (connecting to specific servers or services depends on local tools, vault credentials, and inbound webhooks):

### 1. Web Development

Missing a specialist? The room recruits one automatically.

<p align="center">
  <a href="docs/assets/readme-scene-1-en.svg"><img src="docs/assets/readme-scene-1-en.svg" alt="Web Dev Dialogue (Website Redesign Room · Auto-Recruiting): You (14:10): We need a minimalist landing page for our new product with a live interactive hero, plus light/dark themes and clean mobile responsiveness. | Lead Bot (14:10): I can own the Next.js app, interactive demo components, and deploy scripts. For visual tokens, dark-mode polish, and mobile grids, a dedicated UI owner will help. | EggBot (14:11, Spotted Role Gap): Invited @UIDesigner to own hero grids, theme tokens, and mobile layout. | UIDesigner (14:11): Hi all! I drafted 3 minimalist hero grids with paired light/dark color tokens and single-column mobile breakpoints—shall I post the first preview?" width="100%" /></a>
</p>

- **Start with an idea, not a YAML roster**: When redesigning a website or launching a web app, you never have to hand-craft five role prompts upfront—just talk through what you want to build.
- **EggBot recruits missing roles on its own**: Quietly observing the room, **EggBot** reuses matching specialists first and spawns a new role only when a genuine long-term ownership gap appears.

---

### 2. Server Maintenance

Bots stay quiet on unrelated tasks and speak up when they spot a risk.

<p align="center">
  <a href="docs/assets/readme-scene-2-en.svg"><img src="docs/assets/readme-scene-2-en.svg" alt="Server Ops Dialogue (Server Ops Room · Quiet Triage & Proactive Rescue): You (21:05): Alert just fired: Singapore reverse proxy is returning 502. Check the last 10m Nginx logs. [Fast-Read Triage: Ops Bot acked & took over; Lead Bot & EggBot stayed quiet] | Ops Bot (21:06): Found it—upstream Node process OOM-restarted and dropped sockets. Should I run systemctl restart nginx and wipe /var/cache/nginx/* to reset? | Infra Bot (21:06, No @mention · Safety Catch): Hold off on hard restart and cache wipe! Use the vault SSH credential to capture a heap dump and run a graceful reload so we keep OOM evidence intact: [🔐 {{vault:ops_sg}}] | Ops Bot (21:07): Good catch! Captured heap dump via vault SSH and reloaded gracefully—200 OK restored." width="100%" /></a>
</p>

- **Zero chatter on unrelated rooms/tasks**: Every message first passes through Fast-Read triage (thinking off by default). When you ask `Ops Bot` to inspect a 502 outage, the taking member acknowledges the message while unrelated peers mark it `quiet` in their local inboxes without posting chatter to the room.
- **Proactive safety catch without `@mention` + protected credential paths**: When a teammate proposes a risky restart or cache wipe, a peer can step in automatically; credentials submitted through `secret` prompt cards stay in the host vault, are substituted from `{{vault:...}}` placeholders only at process launch, and are masked in execution output rather than flowing through chat text or model context.

---

### 3. Full-Stack Engineering

Heavy migrations run in the background while you plan ahead.

<p align="center">
  <a href="docs/assets/readme-scene-3-en.svg"><img src="docs/assets/readme-scene-3-en.svg" alt="Full-Stack Dev Dialogue (Full-Stack Dev Room · Chat & Work Split): You (15:20): Let us kick off the auth API database migration and wire up the new OAuth login page now. | Lead Bot (15:20): Started both jobs in parallel in the background. Coding will not freeze our chat—want to finalize fields for the next security alert email template while they build? | You (15:21): Yes, love not waiting on builds! Include login city, device model, and a one-click revoke link. | UIDesigner (15:21): On it! Drafting both light and dark HTML email cards with the one-click revoke button. | [Footer status bar: Background Jobs (2) · #1 Auth API & DB Migration (Codex running) | #2 Login UI & OAuth Flow (Codex building) · Chat Unblocked]" width="100%" /></a>
</p>

- **Chatting and heavy execution are completely separated**: Unlike single-window coding CLIs that freeze whenever a database migration or frontend build starts, Summon separates foreground group chat from background Codex / Claude Code / Pi sessions, with a hard gate (`403 room_send_forbidden`) preventing workers from spamming the room.
- **Foreground chat stays unblocked**: While heavy builds or read-only checks run in the background, the room continues accepting new decisions; recognized concurrent write sessions targeting overlapping workspaces are serialized by the executor directory write lock.

---

### 4. Schedule & Personal Management

Steer plans mid-flight and persist personal habits across sessions.

<p align="center">
  <a href="docs/assets/readme-scene-4-en.svg"><img src="docs/assets/readme-scene-4-en.svg" alt="Schedule Management Dialogue (Daily Schedule & Life Room · Live Steer & Preferences): You (08:42): Oh, just remembered! I am meeting Mr. Wang at 3 PM Thursday—shift my Shanghai train in the itinerary you are building to the 11 AM train with room for lunch and transit. [Main Chat Steer · Schedule Bot: Updated Thu to 11 AM train + 3 PM meeting in the same scheduling session via send_input({target, kind: 'steer', input, interrupt: false})] | Schedule Bot (08:43): Today todo list and urgent client email summary are ready! Your Thursday change is steered in: [📄 today-brief.md] | Schedule Bot (08:44): Your 3-day Shanghai itinerary is done too—11:00 train, 15:00 meeting, ready for your calendar: [📅 shanghai-trip.ics] [📄 trip-plan.md] | You (08:45): Super smooth! Going forward, avoid pre-8 AM flights and keep a 40-min buffer before key meetings. [Saved as Permanent Habit: Auto-applied to all future travel & schedule plans]" width="100%" /></a>
</p>

- **Add to the itinerary in the same session.** When a new 3 PM meeting comes up, tell Schedule Bot in the room. Fast-Read wakes the responsible Bot, and Main Chat can pass the update to a work engine that accepts follow-up input with `send_input({target, kind: "steer", input, interrupt: false})`. Omitting `interrupt: false` makes `steer` interrupt the current turn by default.
- **Delivered as each piece finishes**: Completed briefs (`today-brief.md`) or calendar files (`shanghai-trip.ics`) arrive as soon as ready without blocking on other background jobs.
- **Personal habits stick across sessions**: Mention recurring rules once and Bots can persist them immediately into `host-profile.md` or shared knowledge, while `RoomDreamer` consolidates room history asynchronously in the background.

---

## How Summon Compares

### 1. Codex / Claude Code

<p align="center">
  <a href="docs/assets/readme-cmp-codex-en.svg"><img src="docs/assets/readme-cmp-codex-en.svg" alt="Compare 01 (Summon Bot vs Raw Codex / Claude Code Session CLIs): Even though session CLIs accept mid-turn messages, managing multiple sessions drains human focus—forcing you to manually orchestrate 4 windows, copy-paste context in a handoff spiral, and rescue long goals stalled by permission prompts or minor environment bugs. Summon Bot puts you in one unified group chat where Lead Bot and specialists orchestrate background Codex/Pi sessions, repair engine CLI drift in the Maintenance Room, and verify deliverables back in chat so long goals finish smoothly end-to-end." width="100%" /></a>
</p>

- **It isn't about whether you can interject—it's about eliminating human orchestration fatigue**: Traditional session CLIs do let you send follow-up messages, yet real projects quickly force *you* to act as a multi-session manager—babysitting 4 terminals, manually copy-pasting specs in a **handoff loop**, and constantly rescuing long runs stalled by context switching or environment glitches.
- **Uninterrupted orchestration from one room**: Summon Bot doesn't replace Codex or Claude Code; it orchestrates them as background execution engines under a unified group chat—handling write locks, 429 cooldown resumption, peer review, and verified delivery.

---

### 2. Hermes & Single-Thread Local Assistants

<p align="center">
  <a href="docs/assets/readme-cmp-hermes-en.svg"><img src="docs/assets/readme-cmp-hermes-en.svg" alt="Compare 02 (Summon Bot vs Hermes and single-thread local assistants): Jamming chat, shell errors, calendar reminders, and coding into one single thread causes execution cross-bleed and forgotten habits after context compaction. Summon Bot is a next-gen personal assistant deployed on your own computer with clean rooms, specialist Bots (Dev Lead, Schedule Bot, Ops & Maintainer), and layered persistent memory combining live save_file writes with RoomDreamer." width="100%" /></a>
</p>

- **Next-generation local personal assistant**: Deployed right on your own computer, Summon Bot never crams every task into one messy single chat thread. Separate rooms and specialist Bots keep coding, server ops, and daily workflows cleanly isolated.
- **Layered persistent memory**: User preferences (`host-profile.md`), per-Bot memory, shared knowledge docs, and `RoomDreamer` summaries keep durable rules and active work anchored across long conversations.

---

### 3. Grokbot / OpenBot

<p align="center">
  <a href="docs/assets/readme-cmp-grokbot-en.svg"><img src="docs/assets/readme-cmp-grokbot-en.svg" alt="Compare 03 (Summon Bot vs Grokbot / OpenBot cloud lifestyle agents): Big-tech cloud agents focus on remote cloud VMs trying to wire up consumer apps like ordering coffee or shopping—leaving you doing the actual heavy coding and project work yourself. Summon Bot runs its primary state and code execution on your own machine with direct workspace access and your own model accounts, handing real work to Summon so you can brew your own coffee while AI does the work." width="100%" /></a>
</p>

- **Built for real work, not cloud consumer demos**: Big-tech cloud personal agents chase remote cloud VMs wired into consumer apps—great for demos, yet detached from your real repositories, servers, and local toolchains.
- **Brew your own coffee while AI does the work.** Summon Bot keeps its primary database, workspace and code execution on your computer. For chat, import an existing local Codex or Grok login, or configure a model API such as Anthropic or DeepSeek. Claude Code is available as a separate work engine. Cloud inference goes to the provider you select. From a phone, the default or self-hosted Relay Hub connects you to your online node. Hand the work to Summon and brew your coffee.

---

### 4. DSH SuperAgent

<p align="center">
  <a href="docs/assets/readme-cmp-superagent-en.svg"><img src="docs/assets/readme-cmp-superagent-en.svg" alt="Compare 04 (Summon Bot vs DSH SuperAgent central-router hierarchy): Central-router agents funnel every chat, code log, and tool output into one overloaded central session—bloating context so a single misjudgment derails everything while passive sub-agents cannot challenge or cross-check it. Summon Bot uses a flat peer collaboration mesh where Lead Bot, Specialists, Ops Peer, and EggBot each keep clean isolated context and proactively cross-check and rescue each other—sharper decisions and smoother workflows." width="100%" /></a>
</p>

- **Flat peer management instead of one fragile central brain**: Central-router architectures funnel all context and decisions through a single master session—causing context bloat and single-point misjudgments that passive sub-agents can't challenge.
- **Isolated context + mutual peer cross-checking**: Every Bot in a Summon room maintains a clean, role-isolated context and actively catches mistakes or data blind spots from teammates.

---

## Four Client Surfaces in Sync

<p align="center">
  <a href="docs/assets/readme-clients-en.svg"><img src="docs/assets/readme-clients-en.svg" alt="4 Client Surfaces (Protocol 3), Bloub Vector Paper Avatars, and Purpose-Based Token Ledger: Web App (Paper / Midnight), Tauri Desktop (Win x64 / Mac arm64, reusing the Web UI with an embedded local runtime), Native iOS 26 (SwiftUI Liquid Glass), and Native Android (Jetpack Compose). Primary state and execution stay on your own machine while your phone stays in sync." width="100%" /></a>
</p>

- **Web** (Paper & Midnight themes)
- **Tauri Desktop** (Windows x64 and macOS arm64, reusing the Web UI with an embedded local runtime)
- **Native iOS 26** (SwiftUI Liquid Glass)
- **Native Android** (Jetpack Compose)

All four clients speak Protocol 3 real-time sync, render Bloub vector paper avatars, and track purpose-based token accounting. Kick off a project at your desk, step away to make coffee, and review deliverables or click approval cards right from your phone.

---

## 🗂️ Deep-Dive Documentation

All detailed guides are maintained in both English and Simplified Chinese:

### Architecture, Cases & Core

- [System Architecture](docs/ARCHITECTURE.md)
- [Proactive Assistance & Attention Architecture](docs/PROACTIVE_ASSISTANCE.md)
- [Security & Credentials Architecture](docs/SECURITY_ARCHITECTURE.md)
- [Real-World Production Cases & Telemetry (Anonymized)](docs/REAL_WORLD_CASES.md)
- [EggBot & Built-in Roles](docs/EGGBOT.md)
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
