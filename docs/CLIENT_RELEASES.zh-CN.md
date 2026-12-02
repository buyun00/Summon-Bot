[English](CLIENT_RELEASES.md) | [简体中文](CLIENT_RELEASES.zh-CN.md)

# 客户端发行与更新

Summon Bot 提供四类终端：普通网页、Windows / macOS（Apple Silicon）Tauri 桌面端、Kotlin / Compose 原生 Android 与 SwiftUI 原生 iOS 26。网页与 Tauri 桌面端共用同一套正式页面。

网页定稿、同步原生实现并提交推送后：
- **Windows**：在本机打包并仅就位至本机发行目录（不从本机上传 GitHub）。
- **GitHub Releases（Windows / macOS / Android）**：统一由 GitHub Actions 从同一提交独立构建并发布。
- **iOS**：由 GitHub Actions 签名归档、上传并分发至 TestFlight 内部测试组（`Personal`）及外部测试组（`Alpha Test`），操作见 [iOS 发布与推送教程](IOS_TESTFLIGHT.zh-CN.md)。

## 1. 下载与更新来源顺序

Windows x64 提供 Tauri NSIS EXE 安装包，Apple Silicon macOS 提供签名公证后的 Tauri arm64 DMG，Android 提供通用 APK。iOS 与 Android 首次启动通过中转 Hub 账号登录并选择在线电脑节点。

各端查询与下载按以下规则选取最新版本：

1. **本机与 GitHub 对比取新**：同时探测本机 `http://127.0.0.1:8787`（`D:/Relay-Bot-data/client-releases/<platform>/<arch>`）与公开仓库 [buyun00/Summon-Bot Releases](https://github.com/buyun00/Summon-Bot/releases)，按 `buildNumber` 与版本号比较取较新的一方；本机版本不低于 GitHub 时优先从本机下载，本机过期、缺失或下载失败时直接回退 GitHub 下载，不经过正式主机转发，也不依赖源码目录。
2. **iOS TestFlight 入口**：在根目录 `release.json` 配置 `testflightUrl`（推荐使用苹果官方外部测试公开链接 `https://testflight.apple.com/join/<邀请码>`）后，软件内「设置 → 更新」的 iOS 栏与 GitHub Release 发布页表格会自动显示跳转按钮。

网页“客户端下载与更新”遵循相同来源顺序。远程 `GET /api/releases` 仅返回 GitHub 版本目录与直链；本机入口会对比本机发行物与 GitHub 取较新版本（`?local=1` 仅查本机且不访问 GitHub，`?refresh=1` 跳过缓存即时拉取 GitHub）。浏览器禁止访问本机回环网络时自动回退 GitHub。

Windows、macOS 和 Android 共用一条 [GitHub 最新发布](https://github.com/buyun00/Summon-Bot/releases/latest)。发布页按平台列出 EXE、DMG 和 APK 的下载链接，更新说明只写一次。

客户端从最新发布读取各自的 `latest-<platform>-<arch>.json`，再按清单中的版本链接下载安装包。本机 API 仍在各平台目录提供 `latest.json`。

## 2. 版本递增与 Windows 本地发布

各端统一读取根目录 `release.json` 中的 `version`、递增 `buildNumber`、正式入口地址与 GitHub 仓库名。每次正式发布前先递增版本：

```powershell
npm run release:version
```

该命令同步更新根包、工作区包、锁文件与 Xcode 工程版本，Android 构建直接读取同一 `release.json`。提交并推送后，GitHub Actions 构建公开发行包。自研群在推送处完成交接，用户通过独立客户端安装更新。外部开发者如需同时更新已有运行时并制作 Windows 本机发行物，可在源码根目录运行以下命令。

```powershell
npm run release:all
```

该命令基于当前 Git 提交构建 Windows 本机发行包、正式网页与后端：
- **同协议发布**：可直接更新正式网页与后端，客户端沿各自渠道交付。
- **协议切换发布**：先准备 Windows 本机包，再由安装器核对对应 GitHub Releases 与 TestFlight 组的实际可用状态（已配置 App Store Connect 时直接查询 Apple，否则读取同提交 Actions 分发结果）。
- 首次准备 Tauri 桌面构建依赖可运行：`npm ci --prefix desktop-tauri --no-audit --no-fund`。

也可按需单独执行：

```powershell
npm run release:desktop:tauri
npm run release:web -- --committed-only
```

- 网页制作阶段可运行 `npm run release:web` 安装与现行协议兼容的工作区构建，供唯一正式入口实时查看效果。
- Windows 的 `release:desktop:tauri` 默认仅发布至本机发行目录（`--publish` 同样只发布本机，`--github` 仅供 GitHub Actions 使用）。

## 3. GitHub Actions 自动化构建

[Client releases 工作流](../.github/workflows/client-releases.yml) 在主分支 `release.json` 变更时自动触发，也支持手动选择 `cloud`、`windows-tauri`、`macos-tauri` 或 `android` 运行。工作流仅安装依赖、构建与发布，不运行测试，不启动额外预览服务。

正式构建将安装包和各平台清单上传到同一个 `client-v<版本号>` 草稿。同一提交的三个安装包齐备后，工作流将它标记为 Latest。自 0.8.5 起，每个正式版都保留独立的发布卡片、安装包和更新清单，原版本的下载链接持续可用。单独补建某个平台也使用该版本的草稿。

- **Windows（x64 Tauri）** 在 GitHub Windows runner 上通过 Rust 与 Tauri NSIS 构建 EXE。
- **macOS（Apple Silicon arm64 Tauri）** 在 GitHub Mac runner 上构建 arm64 DMG，使用 Developer ID Application 签名与 Hardened Runtime，完成 Apple 公证并附加票据。[macOS 签名与公证](MACOS_SIGNING.zh-CN.md)
- **Android**：使用 Linux runner、Java 17 与仓库 Gradle Wrapper 构建正式 APK。正式签名沿用既有身份，通过以下 GitHub Actions Secrets 注入（原件仅保留在正式主机私有签名配置中）：
  - `SUMMON_ANDROID_KEYSTORE_BASE64`
  - `SUMMON_ANDROID_KEY_ALIAS`
  - `SUMMON_ANDROID_STORE_PASSWORD`
  - `SUMMON_ANDROID_KEY_PASSWORD`
- **iOS**：由 [ios-testflight.yml](../.github/workflows/ios-testflight.yml) 在主分支 `release.json` 变更或手动触发时签名归档并分发至 TestFlight（内部组 `Personal` 与可选外部组 `Alpha Test`）。

## 4. 各端更新体验

- **Windows Tauri 桌面端**：通过 NSIS EXE 安装至当前用户目录。应用启动后与运行期间自动检查更新（本机探测最长 1.2 秒，失败转 GitHub Releases）并在后台自动下载；就绪后左下角头像亮起提示点，点开头像弹窗菜单点击「安装更新」即可自动停服、静默覆盖并重启新版。
- **macOS Tauri 桌面端**：同样在后台自动检查并下载签名公证后的 arm64 DMG；点开头像弹窗菜单点击「安装更新」后自动停服、静默挂载 DMG、原子替换 `.app` 并重启新版（目录不可写时自动兜底打开已下载的 DMG）。
- **Android**：切回前台自动检查新版并在后台自动下载 APK；就绪后头像亮起提示点，点开头像菜单点击「安装更新」交由系统覆盖安装（首次需允许安装未知来源应用）。
- **iOS**：通过 TestFlight（内部组 `Personal` 或公开外部组 `Alpha Test`）接收并更新版本，详见 [iOS 发布与推送教程](IOS_TESTFLIGHT.zh-CN.md)。

## 5. 正式环境边界

- 作者本机运行独立 Tauri 桌面端内置的 `summon-runtime`（`%LOCALAPPDATA%/Summon Bot/summon-runtime`），业务数据位于既有目录 `D:/Relay-Bot-data`，入口与端口固定不变（外部新装机器无此目录时默认使用 `%APPDATA%\Relay\data` 或 macOS 的 `~/Library/Application Support/Relay/data`）。源码 `dist/` 仅供构建中转；`D:/Relay-Bot-data/client-releases` 不作为后端构建中间目录清理，各目标只保留当前最新发行物。
