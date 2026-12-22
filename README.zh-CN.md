<div align="center">

<img src="web/frontend/icons/icon-192.png" alt="Summon Bot" width="88" />

# Summon Bot

[English](README.md) | 简体中文

**在你电脑上运行的多 Bot 群聊助理**

[![Source and docs checks](https://github.com/buyun00/Summon-Bot/actions/workflows/source-checks.yml/badge.svg?branch=main)](https://github.com/buyun00/Summon-Bot/actions/workflows/source-checks.yml)
[![End-to-end replay](https://github.com/buyun00/Summon-Bot/actions/workflows/replay.yml/badge.svg?branch=main)](https://github.com/buyun00/Summon-Bot/actions/workflows/replay.yml)

[下载安装包](https://github.com/buyun00/Summon-Bot/releases) · [为什么这样设计](docs/DESIGN_DECISIONS.zh-CN.md) · [文档目录](#docs)

</div>

- **[四端共用一套自研 Agent 运行时](docs/CLIENT_ARCHITECTURE.zh-CN.md)**。在网页或 Tauri 桌面端发起任务，用原生 iOS（SwiftUI）或 Android（Compose）接着指挥，任务始终在你的电脑上运行。
- **[输入 Token 缓存命中率 92.19%](docs/REAL_WORLD_CASES.zh-CN.md#本机用量与缓存实测样本)**。单台主机实测，按模型供应商返回完整缓存数据的 4,118 次成功调用加权统计。
- **[HTTP 密钥代理](docs/SECURITY_ARCHITECTURE.zh-CN.md#http-出站代理)**。支持代理的工具只拿到会话令牌，本机代理在转发请求时才注入真实密钥。

## 开始使用

1. 从 [GitHub Releases](https://github.com/buyun00/Summon-Bot/releases) 安装 Windows x64 或 Apple Silicon Mac 桌面端。Tauri 客户端自带本机运行时。
2. 在设置中连接聊天模型。可以使用 Codex 或 Grok 订阅，也可以配置模型 API。需要操作工程时，启用本机工作引擎并授权相应工作区。
3. 在主群说出目标，附上原始资料。持续讨论可以展开成轻量主题，再升格为项目群。
4. 需要在手机上接手时，安装 Android APK 或加入 [iOS TestFlight](https://testflight.apple.com/join/quWXakuV)，通过中转 Hub 选择已配对的在线电脑。

群记录、工作区与执行环境由所选电脑托管。云模型会收到完成请求所需的上下文。数据目录、中转地址和凭据管理见[运行维护](docs/OPERATIONS.zh-CN.md)。

## 一项工作怎样在群里推进

你可以把一份战报交给群里的工程专员做成网页，继续和策划讨论下一章，再随口补一句“按赛季分开，先发第一份”。Summon 负责组织分工、把修改送回正在工作的会话，并把结果带回群里。

**先明确谁负责。** Summon 可以邀请已有专员或创建长期岗位。成员独立判断何时接手，发现方向有误可以直接提出异议。

[![战报示例一，Summon 组织团队并邀请关卡策划](docs/assets/readme-story-1-zh.svg)](docs/assets/readme-story-1-zh.svg)

**聊天与执行并行。** 查资料、核进度和配人各有独立上下文。需要动手时，主对话可调用 Pi、Codex、Claude Code、Antigravity、Grok Build 或 OpenCode。补充要求可以跟着原任务继续走。

[![战报示例二，成员在制作过程中补充资料和修改要求](docs/assets/readme-story-2-zh.svg)](docs/assets/readme-story-2-zh.svg)

**成果和依据一起留下。** 讨论、批注和交付物可以留在群工作区，源码留在挂接的项目里。需要反复比较时，可以让 Bot 建一张[群画布](docs/ROOM_CANVAS.zh-CN.md)。

[![战报示例三，分批交付并保留可复用的经验](docs/assets/readme-story-3-zh.svg)](docs/assets/readme-story-3-zh.svg)

以上是流程示意。想看实际运行中专员如何纠正存储判断、行程通知如何跨天延续，见 [openGym 与 TeslaMate 脱敏实录](docs/REAL_WORLD_CASES.zh-CN.md)。

<details>
<summary>更多图例 · 网页制作、服务器维护、并行开发与行程调整</summary>

[![网页制作中的分工与交付](docs/assets/readme-scene-1-zh.svg)](docs/assets/readme-scene-1-zh.svg)

[![运维专员在重启前提出保留现场的建议](docs/assets/readme-scene-2-zh.svg)](docs/assets/readme-scene-2-zh.svg)

[![后台并行开发时讨论下一项需求](docs/assets/readme-scene-3-zh.svg)](docs/assets/readme-scene-3-zh.svg)

[![在原会话中调整行程并分批接收文件](docs/assets/readme-scene-4-zh.svg)](docs/assets/readme-scene-4-zh.svg)

[![网页、桌面客户端和两种原生移动客户端](docs/assets/readme-clients-zh.svg)](docs/assets/readme-clients-zh.svg)

</details>

<a id="docs"></a>

## 文档目录

| 主题 | 阅读入口 |
| --- | --- |
| 入门与运行 | [交给 AI 部署](docs/DEPLOYMENT.zh-CN.md) · [运行维护](docs/OPERATIONS.zh-CN.md) · [访问认证](docs/WEB_AUTH.zh-CN.md) · [下载与更新](docs/CLIENT_RELEASES.zh-CN.md) |
| 系统设计 | [为什么这样设计](docs/DESIGN_DECISIONS.zh-CN.md) · [消息与状态](docs/ARCHITECTURE.zh-CN.md) · [成员分工](docs/SUPERBOT.zh-CN.md) · [凭据与脱敏](docs/SECURITY_ARCHITECTURE.zh-CN.md) |
| 主动协作 | [张力与授权](docs/PROACTIVE_ASSISTANCE.zh-CN.md) · [轻量主题与收纳](docs/ATTENTION_SURFACE.zh-CN.md) · [真实运行案例](docs/REAL_WORLD_CASES.zh-CN.md) |
| 模型与工具 | [模型路由与用量](docs/MODEL_CONNECTIONS.zh-CN.md) · [工作引擎](docs/AGENT_CONNECTION_SUPPORT.zh-CN.md) · [联网搜索](docs/WEB_SEARCH.zh-CN.md) · [加速与额度](docs/INFERENCE_SPEED.zh-CN.md) |
| 交互与客户端 | [群画布](docs/ROOM_CANVAS.zh-CN.md) · [聊天客户端架构](docs/CLIENT_ARCHITECTURE.zh-CN.md) · [纸片头像](docs/PAPER_AVATARS.zh-CN.md) |
| 开发与发行 | [开发约定](docs/DEVELOPMENT.zh-CN.md) · [TestFlight 与推送](docs/IOS_TESTFLIGHT.zh-CN.md) · [macOS 签名与公证](docs/MACOS_SIGNING.zh-CN.md) |

[参与贡献](.github/CONTRIBUTING.zh-CN.md) · [业务回放](tools/replay/README.zh-CN.md) · [反馈问题](https://github.com/buyun00/Summon-Bot/issues/new/choose) · [私密安全报告](https://github.com/buyun00/Summon-Bot/security/advisories/new)

## 许可证

Summon Bot 的原创代码和文档采用 [MIT 许可证](LICENSE)。第三方组件和素材适用各自的许可证。
