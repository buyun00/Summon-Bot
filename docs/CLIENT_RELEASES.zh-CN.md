[English](CLIENT_RELEASES.md) | [简体中文](CLIENT_RELEASES.zh-CN.md)

# 客户端发行与更新

Summon Bot 提供四类终端：普通网页、Windows / macOS（Apple Silicon）Tauri 桌面端、Kotlin / Compose 原生 Android 与 SwiftUI 原生 iOS 26。网页与 Tauri 桌面端共用同一套正式页面。

网页定稿、同步原生实现并提交推送后：
- **Windows**：在本机打包并仅就位至本机发行目录（不从本机上传 GitHub）。
- **GitHub Releases（Windows / macOS / Android）**：统一由 GitHub Actions 从同一提交独立构建并发布。
- **iOS** 通过 TestFlight 分发，默认内部组为 `Personal`，可选外部组为 `Alpha Test`。[iOS 发布与推送指南](IOS_TESTFLIGHT.zh-CN.md)

## 1. 下载与更新来源顺序

Windows x64 提供 Tauri NSIS EXE 安装包，Apple Silicon macOS 提供签名公证后的 Tauri arm64 DMG，Android 提供通用 APK。iOS 与 Android 首次启动通过中转 Hub 账号登录并选择在线电脑节点。

Windows、macOS 和 Android 比较可用发行物的 `buildNumber`，再比较版本号，相同版本优先选设备本机包。远程安装包直接从 [GitHub Releases](https://github.com/buyun00/Summon-Bot/releases) 下载。本机通过 `http://127.0.0.1:8787` 提供 `<SUMMON_DATA_ROOT>/client-releases/<平台>/<架构>` 下的本机发行物。

- **Tauri 桌面端**并行查询本机和 GitHub 清单。本机请求的超时为 1.2 秒。选中的本机包下载失败时，若 GitHub 包也高于已安装版本，桌面端可改从 GitHub 下载。
- **Android** 先查本机，再查 GitHub，即使找到本机 APK 也会比较两方版本。选中的本机包下载失败时，可改从 GitHub 下载高于已安装版本的 APK。
- **网页**先查询本机，再与发行目录合并。浏览器阻止访问本机时，面板仍可列出 GitHub 发行物。下载按钮直接链接到选中的文件，若链接失效，可刷新目录后重试。
- **iOS** 同步检测 GitHub Latest Release 版本并通过 TestFlight 安装与更新。根目录 `release.json` 的 `testflightUrl` 为「设置 → 更新」、iOS 客户端内跳转及 GitHub Release 表格提供链接。公开测试可填写 Apple 的 `https://testflight.apple.com/join/<邀请码>` 链接。

已登录的远端请求 `GET /api/releases` 会取得 GitHub 目录及直链。本机请求会按平台比较本机与 GitHub 记录。在本机使用 `?local=1` 只读本机发行物，查询 GitHub 时可用 `?refresh=1` 刷新目录。

Windows、macOS 和 Android 共用一条 [GitHub 最新发布](https://github.com/buyun00/Summon-Bot/releases/latest)。发布页按平台列出 EXE、DMG 和 APK 的下载链接，更新说明只写一次。

Tauri 和 Android 从最新发布读取各自的 `latest-<platform>-<arch>.json`，再按清单中的版本链接下载安装包。本机 API 仍在各平台目录提供 `latest.json`。

## 2. 版本递增与 Windows 本地发布

根目录 `release.json` 为构建和分发提供 `version`、递增的 `buildNumber` 和 `githubRepository`。默认中转 Hub 地址由 `.env` 或 GitHub Actions 变量 `SUMMON_HUB_URL` 注入（未配置时在客户端登录页手动填写）。每次正式发布前先递增版本。

```powershell
npm run release:version
```

该命令同步更新根包、工作区包、锁文件与 Xcode 工程版本，Android 构建直接读取同一 `release.json`。提交并推送后，GitHub Actions 构建公开发行包。自研群在推送处完成交接，用户通过独立客户端安装更新。外部开发者如需同时更新已有运行时并制作 Windows 本机发行物，可在源码根目录运行以下命令。

```powershell
npm run release:all
```

该命令基于当前 Git 提交构建 Windows 本机发行包、正式网页与后端：
- **同协议发布**：可直接更新正式网页与后端，客户端沿各自渠道交付。
- **协议变更。** 发布者须先确认同一提交的客户端在 GitHub Releases 和 TestFlight 均可取得，再切换正式运行时。Windows 上的 `release:all` 会先准备本机 Windows 包。普通安装流程无法确认客户端就绪时会告警并可能继续安装，切换时间仍由发布者按远端构建的实际状态安排。
- 首次准备 Tauri 桌面构建依赖可运行：`npm ci --prefix desktop-tauri --no-audit --no-fund`。

也可按需单独执行：

```powershell
npm run release:desktop:tauri
npm run release:web -- --committed-only
```

- 外部开发者在网页制作阶段可用 `npm run release:web` 将工作区改动同步到唯一正式网页入口，前提是改动兼容已部署客户端的协议。
- Windows 的 `release:desktop:tauri` 默认仅发布至本机发行目录（`--publish` 同样只发布本机，`--github` 仅供 GitHub Actions 使用）。

## 3. GitHub Actions 自动化构建

主分支 `release.json` 变更会触发[客户端发行工作流](../.github/workflows/client-releases.yml)。手动运行可选择 `cloud` 构建全平台，也可单选 `windows-tauri`、`windows-lite`、`macos-tauri`、`macos-lite` 或 `android`。勾选 `candidate` 时，工作流只把候选包上传到本次 Actions 的 Artifacts。仅在手动选择 `cloud` 并勾选 `candidate` 时，`macos-tauri` 任务会额外构建并上传无签名的 iOS 模拟器包。工作流无需运行测试套件或启动预览服务。

正式构建将安装包和各平台清单上传到同一个 `client-v<版本号>` 草稿。同一提交的五个安装包齐备后，工作流将它标记为 Latest。自 0.8.5 起，每个正式版都保留独立的发布卡片、安装包和更新清单，原版本的下载链接持续可用。单独补建某个平台也使用该版本的草稿。

- **Windows（x64 Tauri）** 在 GitHub Windows runner 上通过 Rust 与 Tauri NSIS 构建 EXE。
- **macOS（Apple Silicon arm64 Tauri）** 在 GitHub Mac runner 上构建 arm64 DMG，使用 Developer ID Application 签名与 Hardened Runtime，完成 Apple 公证并附加票据。[macOS 签名与公证](MACOS_SIGNING.zh-CN.md)
- **Android**：使用 Linux runner、Java 17 与仓库 Gradle Wrapper 构建正式 APK。正式签名沿用既有身份，通过以下 GitHub Actions Secrets 注入（原件仅保留在正式主机私有签名配置中）：
  - `SUMMON_ANDROID_KEYSTORE_BASE64`
  - `SUMMON_ANDROID_KEY_ALIAS`
  - `SUMMON_ANDROID_STORE_PASSWORD`
  - `SUMMON_ANDROID_KEY_PASSWORD`
- **iOS** 在 `SUMMON_IOS_RELEASE_ENABLED` 为 `true` 时，由主分支的 `release.json` 变更或手动发布触发签名归档与上传。[内测工作流](../.github/workflows/ios-testflight.yml)将每个版本分发到 `Personal`。[外测工作流](../.github/workflows/ios-testflight-external.yml)启用后，每天北京时间 21:17 只为 `Alpha Test` 送审最新可用内测版，当天已送审则跳过。

## 4. 各端更新体验

- **Windows Tauri 桌面端**：通过 NSIS EXE 安装至当前用户目录。应用启动后与运行期间自动检查更新并在后台自动下载；就绪后左下角头像亮起提示点，点开头像弹窗菜单点击「安装更新」即可自动停服、静默覆盖并重启新版。
- **macOS Tauri 桌面端**：同样在后台自动检查并下载签名公证后的 arm64 DMG；点开头像弹窗菜单点击「安装更新」后自动停服、静默挂载 DMG、用 DMG 中的 `.app` 替换已安装应用 并重启新版（目录不可写时自动兜底打开已下载的 DMG）。
- **Android**：切回前台自动检查新版并在后台自动下载 APK；检测到更新或下载中时在首页左上角头像旁显示醒目更新胶囊，点击可直接触发下载或拉起系统覆盖安装（首次需允许安装未知来源应用）；头像菜单与设置页也提供对应入口。
- **iOS**：启动及切回前台时自动同步检测 GitHub Latest Release；发现新版本后在首页左上角头像旁显示醒目更新胶囊，点击直接跳转 TestFlight 更新；头像菜单与设置页「客户端更新」同样支持手动检查与跳转 TestFlight（默认内部组 `Personal` 或可选外部组 `Alpha Test`）。[iOS 发布指南](IOS_TESTFLIGHT.zh-CN.md)

## 5. 正式环境边界

- 本机运行独立 Tauri 桌面端内置的 `summon-runtime`（`%LOCALAPPDATA%/Summon Bot/summon-runtime`），业务数据目录默认位于系统用户目录（Windows `%APPDATA%\Relay\data` 或 macOS `~/Library/Application Support/Relay/data`，可通过 `.env` 的 `SUMMON_DATA_ROOT` 覆写）。源码 `dist/` 仅供构建中转；`<SUMMON_DATA_ROOT>/client-releases` 不作为后端构建中间目录清理，各目标只保留当前最新发行物。
