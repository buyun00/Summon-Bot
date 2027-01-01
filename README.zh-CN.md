<div align="center">

<img src="web/frontend/icons/icon-192.png" alt="Summon Bot" width="88" />

# Summon Bot

[English](README.md) &nbsp;|&nbsp; **简体中文**

**常驻你电脑上的全能 AI 协作团队——既能统筹上百个重型工程会话，也能随身打理日常生活**

[![Release](https://img.shields.io/github/v/release/buyun00/Summon-Bot?filter=client-v%2A&sort=date&display_name=tag&label=Release&color=2563eb)](https://github.com/buyun00/Summon-Bot/releases/latest)
[![Clients: macOS · Windows · iOS · Android · Web](https://img.shields.io/static/v1?label=Clients&message=macOS%20%C2%B7%20Windows%20%C2%B7%20iOS%20%C2%B7%20Android%20%C2%B7%20Web&color=0ea5e9)](docs/CLIENT_RELEASES.zh-CN.md)
[![iOS: TestFlight](https://img.shields.io/static/v1?label=iOS&message=TestFlight&color=0284c7)](https://testflight.apple.com/join/quWXakuV)
[![Engines: Codex · Claude Code · Pi · OpenCode](https://img.shields.io/static/v1?label=Engines&message=Codex%20%C2%B7%20Claude%20Code%20%C2%B7%20Pi%20%C2%B7%20OpenCode&color=4f46e5)](docs/AGENT_CONNECTION_SUPPORT.zh-CN.md)
[![License: MIT](https://img.shields.io/static/v1?label=License&message=MIT&color=10b981)](LICENSE)

[官网](https://summon.jiayan.ink/)&nbsp;· &thinsp;[下载安装包](https://github.com/buyun00/Summon-Bot/releases)&nbsp;· &thinsp;[为什么这样设计](docs/DESIGN_DECISIONS.zh-CN.md)&nbsp;· &thinsp;[核心亮点](#design-highlights)&nbsp;· &thinsp;[同类对比](#comparisons)&nbsp;· &thinsp;[文档目录](#docs)

</div>

https://github.com/user-attachments/assets/0e955cf9-0e41-4c30-ac89-0f5a2829cf26

Summon Bot 是一支驻扎在你主力电脑上的<strong>[全能 AI 协作团队](docs/ONBOARDING_AND_HELP.zh-CN.md)</strong>。这里的[每个 Bot](docs/PAPER_AVATARS.zh-CN.md) 都带着独立专业记忆长期上岗，能在群内乃至跨群分工配合、查证原件、互相质疑与纠错，绝非换套提示词演戏的“赛博 Cosplay”。

它也不止被动等你下指令：依托内置的<strong>[张力系统](docs/PROACTIVE_ASSISTANCE.zh-CN.md)</strong>，团队会把“要不要查、要不要动手、值不值得打扰你”分开判断——无新证据时零 Token 静默休眠，条件成熟或在你的<strong>可撤回长期委托</strong>边界内趁空闲做出真成果时，才主动带着答案敲门。

依托全端实时同步，哪怕你出门在外只揣着手机，或坐在一台没装任何 AI 工具与开发环境的轻量电脑前，也能像直接坐在工作机屏幕前一样丝滑掌舵全局；遇到需要反复比对或持续追踪的事务，随时在群里展开<strong>自定义交互画布</strong>，把你的各类专属小工具集于一处。小到健身打卡、行程与周末出游，大到同时统筹几十上百个重型 AI 会话并行攻坚，都能在一间群聊里稳妥接住。

---

<a id="design-highlights"></a>

## 为什么 Summon 用起来不像传统的 Agent 工具

### 1. 坐进后排报目的地就走：连方向盘都省掉的 Cybercab

打开传统 Agent 客户端往往像进驾驶舱开飞机，满屏都是模型下拉框、思考档位旋钮、节点连线和终端日志。Summon 走的是 <strong>Cybercab（无人专车）</strong>路线：选模路由、推理深度升档与多账号额度油箱统统藏进引擎盖下，你只管坐进最熟悉的群聊报出目的地，缺人自动拉专员，复杂调度全程自动驾驶。

[![1. 坐进后排报目的地就走：连方向盘都省掉的 Cybercab](docs/assets/readme-highlight-1-cybercab-zh.svg)](docs/assets/readme-highlight-1-cybercab-zh.svg)

<br>

### 2. 敢查源码唱反调的真同事，聊出干货还不掀“群聊风暴”

群里的专员带着长期岗位记忆上岗，发现主控派工假设有误，会直接去翻一手源码当场纠偏，从不凑热闹演“收到，同意楼上”的客套戏。靠程序记账、秒级快读（Fast-Read）分流，在 openGym 案例中，43 条 Bot 消息里有 22 条（51%）仅用 `details` 在内部交接——<strong>分工干脆利落，也彻底杜绝 AI 互相接话烧光 Token 的群聊风暴</strong>。

[![2. 敢查源码唱反调的真同事，聊出干货还不掀“群聊风暴”](docs/assets/readme-highlight-2-teamwork-zh.svg)](docs/assets/readme-highlight-2-teamwork-zh.svg)

<br>

### 3. 聊天与重型施工分离：边做边聊，半途改口不断线

主对话只管沟通与拍板，Codex、Claude Code、Pi 等重型工作引擎在后台独立持有工程现场；无论在手机还是没装任何开发环境的电脑上都能随时接手。任务跑到一半，你可以一边秒查进度、聊下一章方案，一边随口补一句“按赛季分开，先发第一份”——<strong>变更会带着版本增量精准注入正在干活的原会话，既不卡死聊天，也不用推倒重来</strong>。

[![3. 聊天与重型施工分离：边做边聊，半途改口不断线](docs/assets/readme-highlight-3-separation-zh.svg)](docs/assets/readme-highlight-3-separation-zh.svg)

<br>

### 4. 自定义分屏画布：把散落各处的专属小工具收进同一个群

气泡留住讨论来龙去脉，画布摆开你的趁手小工具。任何群都能在左侧展开自包含的<strong>自定义交互画布（Room Canvas）</strong>，把海报审稿台、参数滑杆、健身看板或周末行程比选集于一处，右侧保留可自由拖宽或收起的群聊随时一句话微调工具本身——每一间群，都是一个随造随用的微应用。

[![4. 自定义分屏画布：把散落各处的专属小工具收进同一个群](docs/assets/readme-highlight-4-canvas-zh.svg)](docs/assets/readme-highlight-4-canvas-zh.svg)

<br>

### 5. 张力驱动的主动协作（L1 → L5）：无事零空转，有事带着答案敲门

传统工具要么纯被动（L1）等你催，要么靠定时 Cron 机械轮询——没变化也空烧 Token、动辄刷屏。Summon 内置的<strong>[张力系统](docs/PROACTIVE_ASSISTANCE.zh-CN.md)</strong>将<strong>认知张力</strong>（值不值得查）、<strong>行动张力</strong>（有没有授权做）与<strong>交互张力</strong>（值不值得打扰你）拆开判断：程序先零成本比对变化，无新证据时零自主模型调用，十个 Bot 看到同一件事也共用一次查证；既能按原委托主动跟进（L3），也能从跨群返工中主动发现机会（L4），并在你确认过的<strong>可撤回长期委托</strong>边界内趁前台空闲用剩余额度做隔离实验、自检修复（L5）——前台有任务立刻让路，做出真结论才敲门汇报。

[![5. 张力驱动的主动协作（L1 → L5）：无事零空转，有事带着答案敲门](docs/assets/readme-highlight-tension-zh.svg)](docs/assets/readme-highlight-tension-zh.svg)

<br>

### 6. 越用越懂你，反而更省 Token：三层活体记忆与 92.19% 缓存命中

三层作用域记忆（全局画像 × 项目活规矩 × 专员个体技能）配合空闲时的后台“做梦”机制（`RoomDreamer`），自动把碎片对话蒸馏成跨群复用的个人偏好与项目经验；参考资料只挂目录摘要、按需直读原件，绝不塞爆上下文。配合张力调度下的闲置热收纳与严格锁死静态前缀的上下文组装，<strong>单机 4,118 次真实调用实测输入缓存命中率达 92.19%</strong>。

[![6. 越用越懂你，反而更省 Token：三层活体记忆与 92.19% 缓存命中](docs/assets/readme-highlight-5-memory-cache-zh.svg)](docs/assets/readme-highlight-5-memory-cache-zh.svg)

<br>

### 7. 把工作交给主力机：凭据代理、可撤回委托与阶段确认

通过本机 `HTTP Secret Broker` 发起请求时，工具只拿临时令牌，代理在请求发出前注入真实密钥；若改用环境变量直接传递密钥，指定工具可以读取真值。跨会话自主探索须经用户确认<strong>可撤回长期委托卡</strong>（随时一键暂停或撤权），而“仅讨论”与阶段确认会提醒团队复核授权范围，不会强制锁住写入。

[![7. 把工作交给主力机：凭据代理、可撤回委托与阶段确认](docs/assets/readme-highlight-6-security-zh.svg)](docs/assets/readme-highlight-6-security-zh.svg)

---

<a id="comparisons"></a>

## 和其他 AI 工具相比，Summon 到底有什么不同？

市面上已经有很强的单兵编码 CLI 和云端轻量助手，Summon 补上的是“既能统御本机重型引擎、又能零门槛打理日常”那块拼图：

| 维度 &#8199;&#8199;&#8199;&#8199;&#8199;&#8199;&#8199;&#8199;&#8199;&#8199; | Summon&nbsp;Bot | Codex&nbsp;/&nbsp;CC 等 ADE | Orca 等编排器 | Muse 等云端 PA | 小龙虾 / OpenBot |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **产品形态** | **Cybercab 群聊 + 分屏画布** | 单兵编码窗口（靠人肉多开） | 多终端分屏 + Worktree 面板 | 厂商封闭云虚拟机助手 | 单窗操作助手 / 文本传话筒 |
| **场景跨度** | **百路重型工程 + 7×24 日常** | 仅单仓改代码，不管生活 | 专注提 PR 与工单，无日常 | 轻量消费代办，隔绝本机 | 单管道易串味，或锁云端 |
| **协作拓扑** | **静默快读 + 查原件提异议** | 靠人肉跨窗口复制粘贴 | 中心主脑派单，难反向纠偏 | 单主代理 + 权限哨兵 | 手配 JSON 绑号 / 轮流喊话 |
| **主动协作** | **三类张力 · L1–L5 · 无变化零调用** | 纯被动 L1，关窗即止 | 被动接工单，无跨项发现 | 轻量云提醒，碰不到工程 | 机械 Cron 轮询，易空烧刷屏 |
| **记忆与成本** | **三层做梦记忆 · 92.19% 缓存** | 单会话上下文，关窗即散 | 静态 Markdown 笔记 | 黑盒云记忆，锁专属月费 | 长聊易压缩失忆 |
| **安全与协议** | **HTTP 凭据代理 + 阶段提醒 · MIT** | 终端弹窗，离开桌面即卡住 | MIT · 偏本地全权信任 | 闭源商业托管服务 | 一次性粗放授权 / 限商用 |

### 1. 对比直接多开 Codex / Claude Code 等对话式 ADE

Codex 和 Claude Code 单兵战斗力极强——Summon 底层正是直接调度它们干重活。差别在于多线并行与长线跟进的体感：直接开四五个窗口跑大项目，<strong>你得自己当最累的“人肉接线员”</strong>，手贴接口变更、盯权限弹窗、一离桌就失联，而且它们永远停在<strong>纯被动 L1</strong>，关窗后不会记着跨天承诺或主动复盘返工；Summon 给这群猛将配了一间<strong>全端同步、带张力系统的指挥室</strong>，长期专员自动拆活对齐依赖、把未解问题和到期承诺留在运行时里条件成熟自动续推，你揣着手机下楼买杯水也能顺手批卡放行。

[![1. 对比直接多开 Codex / Claude Code 等对话式 ADE](docs/assets/readme-cmp-1-ade-zh.svg)](docs/assets/readme-cmp-1-ade-zh.svg)

<br>

### 2. 对比 Orca 等多 Agent 编排工作台

Orca 等编排器擅长把多个 CLI 终端、Git Worktree、Diff 视图与工单看板并排铺满显示器，像一套为硬核程序员打造的<strong>“多引擎操作台 + 单中心主脑派单”</strong>：不仅非技术同伴上手门槛高、只能被动跑人建好的代码工单，中心 Coordinator 一旦看走眼，底下被动领单的子 Agent 也会跟着跑偏。Summon 把复杂的终端仪表收进引擎盖，只留<strong>零门槛群聊与按需自定义画布</strong>；群里是能独立快读、敢查原件提异议（`object_decision`）的扁平队友，再加上空闲时的<strong>张力反思（Reflection）</strong>从多次跨群返工中主动发现盲区并提出实验验证，连零代码策划都能一周并行跑通 6 个项目，顺手把日常小工具一起包圆。

[![2. 对比 Orca 等多 Agent 编排工作台](docs/assets/readme-cmp-2-orca-zh.svg)](docs/assets/readme-cmp-2-orca-zh.svg)

<br>

### 3. 对比 Muse 等云端 Personal Agent

以 Meta Muse 为代表的大厂个人 Agent 住在厂商托管的封闭云虚拟机（Cloud VM）里，绑定自家月费模型：查网页、做点轻量云端提醒很顺手，但隔着一层云沙盒，<strong>你电脑里的私有代码仓、内网环境、本地编译链以及现成的 Codex / Claude 订阅它统统够不着</strong>，真正费神的重活还得你自己熬夜干。Summon <strong>100% 驻留在你自己的主力机上</strong>，自由混搭手头已有的全部订阅，并靠<strong>张力系统</strong>把主动性真正落地到生活与工程两端——平时零打扰，临近周末或新模型解锁时，一边把平地露营地筛好，一边趁电脑空闲用剩余额度跑完本地沙箱评测再带着结论敲门，放心去冲咖啡，真工作交给它。

[![3. 对比 Muse 等云端 Personal Agent](docs/assets/readme-cmp-3-pa-zh.svg)](docs/assets/readme-cmp-3-pa-zh.svg)

<br>

### 4. 对比“小龙虾（OpenClaw）”与 GrokBot / OpenBot 等 Bot 项目

同样做常驻 Bot，Summon 把功夫下在了长年跑不崩的运行时细节上：<strong>小龙虾（OpenClaw）</strong>把闲聊、机械 Cron 轮询报错与改代码全炖在一个窗口里，没变化也容易空烧 Token、聊久了串味失忆，想分角色还得手搓 `SOUL.md` 和 JSON 绑外部机器人；<strong>GrokBot</strong> 锁在云端主机，<strong>OpenBot</strong> 则靠 `SPEAK/YIELD` 文本传话筒轮流接话、一次性粗放授权且受 Polyform 非商用协议限制。Summon 开箱自带<strong>主群 → 轻量主题 → 项目群</strong>自然分流、<strong>三类张力调度（无新证据零自主调用 + 可撤回长期委托卡）</strong>、openGym：43 条 Bot 消息中 22 条仅内部交接（51%）、`RoomDreamer` 三层做梦记忆（92.19% 缓存命中）、`HTTP Secret Broker` 临时令牌与无附加限制的 <strong>MIT 协议</strong>，从个人日用到团队产线都能稳稳扛住。

[![4. 对比“小龙虾（OpenClaw）”与 GrokBot / OpenBot 等 Bot 项目](docs/assets/readme-cmp-4-bots-zh.svg)](docs/assets/readme-cmp-4-bots-zh.svg)

---

<a id="docs"></a>

## 文档目录

| 主题 | 阅读入口 |
| --- | --- |
| 入门与运行 | [交给 AI 部署](docs/DEPLOYMENT.zh-CN.md) · [运行维护](docs/OPERATIONS.zh-CN.md) · [访问认证](docs/WEB_AUTH.zh-CN.md) · [下载与更新](docs/CLIENT_RELEASES.zh-CN.md) |
| 系统设计 | [为什么这样设计](docs/DESIGN_DECISIONS.zh-CN.md) · [消息与状态](docs/ARCHITECTURE.zh-CN.md) · [成员分工](docs/SUPERBOT.zh-CN.md) · [凭据与脱敏](docs/SECURITY_ARCHITECTURE.zh-CN.md) |
| 主动协作 | [张力与授权](docs/PROACTIVE_ASSISTANCE.zh-CN.md) · [轻量主题与收纳](docs/ATTENTION_SURFACE.zh-CN.md) · [真实运行案例](docs/REAL_WORLD_CASES.zh-CN.md) |
| 模型与工具 | [模型路由与用量](docs/MODEL_CONNECTIONS.zh-CN.md) · [工作引擎](docs/AGENT_CONNECTION_SUPPORT.zh-CN.md) · [联网搜索](docs/WEB_SEARCH.zh-CN.md) · [加速与额度](docs/INFERENCE_SPEED.zh-CN.md) |
| 交互与客户端 | [首次使用与群内帮助](docs/ONBOARDING_AND_HELP.zh-CN.md) · [群画布](docs/ROOM_CANVAS.zh-CN.md) · [聊天客户端架构](docs/CLIENT_ARCHITECTURE.zh-CN.md) · [纸片头像](docs/PAPER_AVATARS.zh-CN.md) |
| 开发与发行 | [开发约定](docs/DEVELOPMENT.zh-CN.md) · [TestFlight 与推送](docs/IOS_TESTFLIGHT.zh-CN.md) · [macOS 签名与公证](docs/MACOS_SIGNING.zh-CN.md) |

[官网](https://summon.jiayan.ink/) · [下载安装包](https://github.com/buyun00/Summon-Bot/releases) · [参与贡献](.github/CONTRIBUTING.zh-CN.md) · [业务回放](tools/replay/README.zh-CN.md) · [反馈问题](https://github.com/buyun00/Summon-Bot/issues/new/choose) · [私密安全报告](https://github.com/buyun00/Summon-Bot/security/advisories/new)

## 许可证

Summon Bot 的原创代码和文档采用 [MIT 许可证](LICENSE)。第三方组件和素材适用各自的许可证。
