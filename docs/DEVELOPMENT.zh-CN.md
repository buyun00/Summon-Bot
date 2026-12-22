[English](DEVELOPMENT.md) | [简体中文](DEVELOPMENT.zh-CN.md)

# 开发方式与约定

仓库级总约定见 [AGENTS.md](../AGENTS.md)；用户后续明确指令优先。

## 1. 命名与目录边界

- 产品展示名统一为 `Summon Bot`，GitHub 仓库名为 `Summon-Bot`，根 npm 包名为 `summon-bot`，工作区包命名空间为 `@summon/*`，脚本命令前缀为 `summon:*`，代码类型前缀为 `Summon`，环境变量前缀为 `SUMMON_`。
- 现有源码、后端安装与数据目录位置固定不变；桌面端与 Android 沿用既有应用 ID 与签名身份；iOS 工程使用 `ios/Summon.xcodeproj`，Bundle ID 为 `org.lin0.summon`，并接入生产 APNs 推送。
- 客户端升级时一次性迁移旧本地配置、凭据与缓存，成功后删除旧项，不保留双轨兼容层。

## 2. 双轨开发与发布流程

两条开发路径均通过 Git `main` 交接。动源码前先查 `git status`，工作树有未提交改动时先向用户确认。

1. **外部直接开发（快轨调试 → 定稿发布）**：
   - **网页先制作与调试**：新功能与界面改动先在网页端实现，并在唯一正式入口查看效果。制作阶段可在外部终端运行 `npm run release:web` 将兼容现行客户端协议的未提交修改快速同步到本机运行中的 Tauri `summon-runtime` 并平滑重启；不提前发布客户端更新包。
   - **同步原生端与桌面代码**：网页定稿后，将确定的行为、视觉与协议变更同步实现到 iOS（SwiftUI）、Android（Kotlin/Compose）以及必要的 Tauri 桌面端代码（`desktop-tauri/`）。
   - **统一基线提交并推送**：按 `npm run release:version` 递增版本与构建号，提交并推送至 `main`，由 GitHub Actions 统一出包。
2. **Summon 内部自研群开发（彻底隔离轨）**：
   - 在 Summon 自研开发群进行修改时，Bot 与工作引擎只修改源码仓库目录，**严禁在 Summon 内部会话执行 `release:web` / `release:all` 或直接启停正式服**（防止排空死锁与进程树终止）。
   - 自研群改完后按实际改动自检，再执行 `npm run release:version`、提交并推送至 GitHub。
   - GitHub Actions 打包发布后，本机独立 Tauri 客户端自动检测并下载新版，由用户点击「安装更新」一次性更新桌面端、网页与内置后端运行时。
3. **分渠道构建发布**：
   - GitHub Releases 上的 Windows（`windows/x64-tauri`）、macOS（仅 Apple Silicon `macos/arm64-tauri`，Developer ID 签名与 Apple 公证）与 Android 正式包统一由 GitHub Actions 从同一提交构建并发布；
   - iOS 由 GitHub Actions 签名归档并分发至 TestFlight（内部组 `Personal` 与可选外部公开组 `Alpha Test`）；
   - 如外部开发需在 Windows 本地提前验证安装包，可运行 `npm run release:desktop:tauri` 仅发布至本机发行目录（`<SUMMON_DATA_ROOT>/client-releases`），不从本机上传 GitHub。
4. **协议变更顺序**：若本次改动涉及协议版本升级，须先确保同提交的客户端发行包在 GitHub Releases 与 TestFlight 均可取得，再切换正式环境。

## 3. 四类终端形态与更新方式

| 终端 | 技术实现 | 更新方式 |
| --- | --- | --- |
| 网页 | 普通浏览器网页 | 本机 Tauri 内置运行时更新后，刷新网页即生效 |
| 桌面端（Windows / macOS） | Tauri 外壳加载正式网页并内嵌 `summon-runtime`（`desktop-tauri`） | 后台检查并下载更新。点击头像菜单「安装更新」会停止本机运行时，安装后重新启动。Windows 使用 NSIS 静默安装，macOS 用下载的 DMG 替换已安装的应用包。 |
| Android | Kotlin / Jetpack Compose 原生客户端 | 前台检查新版并后台自动下载 APK，点头像菜单「安装更新」交系统覆盖安装 |
| iOS | SwiftUI 原生客户端（iOS 26+） | 通过 TestFlight（默认内部组 `Personal`，可选外部组 `Alpha Test`）安装与更新 |

## 4. 本机环境配置与发行来源

| 用途 | 位置 |
| --- | --- |
| 源码 Git 仓库 | 本地仓库目录（本机覆盖项写在未提交的 `.env`，模板见 [`.env.example`](../.env.example)） |
| 本机运行主体 | 独立 Tauri 桌面端内置运行时（`%LOCALAPPDATA%/Summon Bot/summon-runtime`） |
| 正式业务数据 | 由 `SUMMON_DATA_ROOT` 指定；未配置时默认使用 `%APPDATA%\Relay\data`（Windows）或 `~/Library/Application Support/Relay/data`（macOS） |
| Windows 本机发行物（可选本地预发） | `<SUMMON_DATA_ROOT>/client-releases` |
| 各平台远程发行物 | GitHub Releases：`buyun00/Summon-Bot` |

Tauri 并行查询本机与 GitHub 清单，Android 先查本机再查 GitHub。两者选择可用的较新版本，相同时优先本机。网页面板比较发行目录，直接链接到所选安装包。远程安装包从 GitHub 下载，iOS 通过 TestFlight 更新。本机发行目录按目标保留最新版。GitHub Releases 从 0.8.5 起按版本保留已发布的安装包。安装包绝不提交进源码 Git，也不长期滞留源码 `dist/`。操作细节见 [客户端发行与更新](CLIENT_RELEASES.zh-CN.md)。

## 5. 纯开发阶段约束与交付准则

- **唯一正式环境**：仅运行本机 Tauri 内嵌运行时（`http://127.0.0.1:8787`，远程经由 `SUMMON_HUB_URL` 中转），直接使用 Summon 客户端查看与验证，不再创建或启动开发、测试、临时预览服务及独立数据根。源码修改通过 [运行维护](OPERATIONS.zh-CN.md) 中的正式构建安装流程交付。
- **本机运行环境和构建目录**使用最新版。每次交付同步更新运行引用，清理本机旧版本、旧配置、过时文档、构建中间目录、回退副本与旧兼容层。数据结构变更通过一次性转换保留有效对话、记忆、工具记录与用户文件，完成后移除转换代码。
- **不主动扩展验证范围**：除非用户另行明确要求，不自动运行回归、单元、集成、浏览器或真实模型测试，不补写测试或恢复已删除测试入口；不计算或比对文件/目录/数据哈希；不以额外验收报告或回执作为交付前置条件。
- **环境与凭据**：构建与安装使用 Node.js 24+；模型与签名凭据沿用正式数据根的私有配置，不为看效果向模型发送样例任务或填充已清空的历史对话。
- **如实处理错误与交付**：遇到真实运行或构建错误时直接修复并继续原任务；只有具体缺失条件确实导致无法继续时才报告阻塞。交付时如实说明已修改、已执行与仍未完成的事项。

<a id="engine-dispatch"></a>

## 6. 工作引擎调度与联网搜索

**以完成用户目标所需的能力和证据为准。** 工作引擎是常规执行方式。设计、实现和评审时，禁止把减少启动次数当成成功指标。主对话可以直接启动合适的引擎，已有同一任务的可续接会话时复用上下文。`pi` 适合独立处理一段上下文，`exec` 适合执行明确的命令，两者都不是派工前置步骤。保留用户指定工具、授权、停止、隐私、预算和 `pi_nesting_forbidden` 边界。

已启用且获授权的工作引擎默认可以承接联网任务。无需事先验证引擎内置工具或运行搜索探针。聊天 API 与订阅按[厂商工具速查](../bundled-skills/settings/references/web-search.md)识别协议，按需确认并更新。下表每行描述独立情形，无需逐级试错。连接隔离和结果判定见[联网搜索与证据判断](WEB_SEARCH.zh-CN.md)。

| 情形 | 主对话应如何处理 |
| --- | --- |
| 任务需要深入调查、交叉查证或结合工作区分析 | 直接派给具备所需能力的工作引擎，让引擎自主使用其搜索和研究工具。即使聊天模型能联网，也无需先搜一轮。 |
| 一般联网问答，当前聊天 API 或订阅支持所需搜索 | 使用当前连接和模型的原生工具。尊重用户指定的连接和禁用设置，不静默改用其他付费账号。 |
| 当前模型无法联网、原生搜索失败或证据不足，且有可联网的工作引擎 | 主对话在已有授权内自动启动或续接该引擎，带上原问题、已有证据和待核实项。无需等用户点名引擎。 |
| 当前模型的原生搜索和可联网的工作引擎都不可用 | 仅在允许联网时提供最基础的公开网页搜索，支持初次问答、查阅官方说明和配置工作引擎。优先免额外密钥、无需自建服务的方案。说明证据局限，不把兜底结果当作已完成的深度调查。 |

**能力发现。** API 与订阅接入时自动探测，连接配置或模型变化时重新判定，使用中根据服务端工具声明、实际调用事件和明确的协议错误持续更新。按连接、接口地址、协议、模型和工具分别记录“未知”“支持”或“不支持”。临时超时或限流只影响当次可用性。让工具列表和调用说明与记录同步，不能仅凭品牌、聊天连通或一段生成文本认定支持搜索。

**如何评审。** 平台提供真实能力和可用状态，由 AI 判断任务和证据是否充分。禁止用关键词、字数、步骤数或“看起来很简单”预测兜底搜索的质量。即使只问一句“附近的展会今天还开吗”，缺少原生搜索且有可联网引擎时也应直接派工。新用户尚未配置引擎且聊天模型无法联网时，才适合用基础搜索查安装文档。

## 功能变化写在哪里

使用指南直接写用户现在能做什么、入口在哪里、需要什么条件。涉及架构取舍时，在[设计说明](DESIGN_DECISIONS.zh-CN.md)或对应专题里写清当初遇到的问题、选择的理由、付出的代价和保留的边界。比如“为什么额度提醒不会自动关掉加速”，比一份按文件排列的改动清单更有助于理解行为。

实施顺序和逐次修改可从提交历史追溯。真实案例保留日期、环境和统计口径。已知操作风险写在对应步骤旁。中英文页面同步更新，首页按主题提供入口。

## 源码与文档检查

在仓库根目录使用 Node.js 24+、npm 和 Git 运行以下命令。新检出的仓库即可执行两项离线检查。

| 命令 | 检查内容 |
| --- | --- |
| `npm run check` | 检查 Git 管理的 JS/MJS/CJS 语法，解析 JSON 文件，按每个包的目录检查 npm 脚本显式引用的本地入口，并执行文档检查。 |
| `npm run check:docs` | 检查 Markdown 链接、图片、HTML 的 `href` 和 `src`、Git 路径大小写、标题与自定义锚点，以及源码行号范围。读者应能从任一根 README 沿链接到达 `docs/` 下每份 Markdown。随附技能、引擎指南和 Bot 指令按各自的运行时入口识别。 |
| `npm run check:docs:external` | 手动联网巡检 HTTP(S) 链接，确认返回 404 或 410 时命令失败。另列访问受限、限流、超时及其他无法确定的响应。 |

文档如需声明当前产品版本或构建号，可分别独占一行，用 `当前 Summon Bot 版本` 或 `当前 Summon Bot 构建号` 标注。检查会将数值与本次检出的 [release.json](../release.json) 对照。依赖版本、示例和历史版本保留各自的数值。

分支推送和拉取请求自动运行离线总检查。npm 包清单或锁文件发生变化时，CI 还会在所属安装目录执行 `npm ci --ignore-scripts`。根锁文件管理 `bot`、`web`、`capabilities`，Tauri 和 Relay 各有独立锁文件。[GitHub 工作流](../.github/workflows/source-checks.yml)

端到端回放在一次性 Linux 运行机上使用合成群。推送到 `main` 且涉及运行时、回放框架或发版清单变更时，CI 自动以零真实模型调用运行确定性 `release` 集合，同时保留手动按例派发。案例选择、单 Bot 真实模型、预算及退出码见[端到端回放说明](../tools/replay/README.zh-CN.md)。[回放工作流](../.github/workflows/replay.yml)

## 模块与运行时文档

运行时从固定的 `instructions.md`、`guide.md`、`SKILL.md` 读取中文原文。各文件旁的英文版说明相同的角色与工具。

| 用途 | 文档 |
| --- | --- |
| 模块 | [Android](../android/README.md) · [iOS](../ios/README.md) · [Web](../web/README.md) · [Bot 运行时](../bot/README.zh-CN.md) · [能力服务](../capabilities/README.zh-CN.md) · [Relay Hub](../relay/README.md) |
| 角色 | [SuperBot 体系与内置角色](SUPERBOT.zh-CN.md) · [历史兼容：EggBot 角色指令](../bundled-bots/eggbot/instructions.md) |
| 工作引擎 | [AGY](../bundled-engines/agy/guide.md) · [Claude Code](../bundled-engines/claude-code/guide.md) · [Codex](../bundled-engines/codex/guide.md) · [Grok Build](../bundled-engines/grok-build/guide.md) · [OpenCode](../bundled-engines/opencode/guide.md) |
| 平台技能 | [群消息](../bundled-skills/chatroom/SKILL.md) · [文件与知识](../bundled-skills/host-files/SKILL.md) · [凭据](../bundled-skills/secrets/SKILL.md) · [自更新](../bundled-skills/self-update/SKILL.md) · [工作会话](../bundled-skills/sessions/SKILL.md) · [设置](../bundled-skills/settings/SKILL.md) · [唤醒](../bundled-skills/wakeups/SKILL.md) · [入站钩子](../bundled-skills/webhooks/SKILL.md) |
| 设计取舍 | [客户端模块边界](CLIENT_ARCHITECTURE.zh-CN.md) · [系统设计与取舍](DESIGN_DECISIONS.zh-CN.md) |
