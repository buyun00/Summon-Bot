[English](DEPLOYMENT.md) | [简体中文](DEPLOYMENT.zh-CN.md)

# 交给 AI 部署

这份文档面向操作源码仓库与本机环境的 AI 助手。开始前请先阅读项目约定，再根据当前任务选择启停、网页制作或正式发布；安装与运行细节以 [运行维护](OPERATIONS.zh-CN.md) 和 [客户端发行与更新](CLIENT_RELEASES.zh-CN.md) 为准。

## 1. 可以直接发给 AI 的指令

```text
请帮我部署或更新 Summon Bot。

先阅读 AGENTS.md、docs/DEVELOPMENT.zh-CN.md、docs/DEPLOYMENT.zh-CN.md、
docs/OPERATIONS.zh-CN.md 和 docs/CLIENT_RELEASES.zh-CN.md，再检查当前代码与已有安装。
只处理本次任务负责的文件，保留其他进行中的改动。

沿用仓库约定的唯一正式环境、安装目录和数据根，保留有效对话、
记忆、工具记录与用户文件。需要凭据时读取已有私有配置，
不要把凭据写进代码、聊天、日志或提交。

识别发起方。外部 IDE 可以将网页改动同步到已运行的 Tauri 实例。
Summon 自研群交付到源码仓库，提交并推送后由 GitHub Actions 构建，用户在独立客户端安装更新。
Windows、macOS 和 Android 的公开包均由 Actions 发布，iOS 经 TestFlight 分发。

只完成当前任务必要的构建、配置和启停，不另起开发或预览服务。
遵守仓库关于不自动运行或补写测试、不计算或比对哈希的约定，
不追加额外验收门禁。出现实际错误就处理该错误。
完成后说明修改、部署和各端产物的实际状态。
```

## 2. 当前部署目标

| 用途 | 位置 |
| --- | --- |
| 源码仓库 | 本地克隆目录（在根目录 `.env` 配置本机覆盖项，模板见 [`.env.example`](../.env.example)） |
| Windows 运行主体 | 独立 Tauri 客户端内嵌的 `%LOCALAPPDATA%/Summon Bot/summon-runtime` |
| 正式业务数据 | 默认 `%APPDATA%\Relay\data`（Windows）或 `~/Library/Application Support/Relay/data`（macOS），可通过 `SUMMON_DATA_ROOT` 覆写 |
| Windows 本机发行物 | `<SUMMON_DATA_ROOT>/client-releases` |
| 各平台远程发行物 | GitHub Releases：`buyun00/Summon-Bot` |
| 客户端远程配对中转 Hub | 由 `SUMMON_HUB_URL`（本地 `.env` 或 GitHub Actions 变量）注入，或在客户端登录页手动填写 |
| 中转 Hub 的 HTTPS 证书 | 推荐使用 Caddy / Nginx 自动向 Let's Encrypt 申请并续期证书 |
| 本机客户端内部回环地址 | `http://127.0.0.1:8787` |

- 外部用户直接安装桌面发行包时，新机器默认将数据存放在系统用户目录；若需要在本机指定自定义数据根或默认 Hub 地址，可复制 [`.env.example`](../.env.example) 为 `.env`（或设置用户级环境变量 `SUMMON_DATA_ROOT` / `SUMMON_HUB_URL`）。

- 运行需要 Node.js 24+，Windows 构建所用运行时须避开受 libuv TCP keepalive 缺陷影响的旧版本（详见 [运行维护 · 发行与升级](OPERATIONS.zh-CN.md#2-发行与升级)）。依赖由 `package-lock.json` 锁定，需要安装时在源码根目录运行 `npm ci`。
- 模型连接与用途路由表保存在数据根 `config/model-connections.json`，托管模型凭据保存在 `config/model-credentials.json`，环境变量与自定义密钥统一加密保存在 `config/vault.enc`（升级首启时自动迁移旧版明文 `vault.json` / `runtime.env`，详见[安全与凭据架构](SECURITY_ARCHITECTURE.zh-CN.md)）。本机 Codex / Grok 导入直接引用其登录文件，绝不将密钥写入聊天或代码。客户端签名与发布凭据沿用既有私有配置及当前应用 ID。
- 首次启动后可在网页设置中配置模型连接、用途路由表与执行连接，并创建群聊与 Bot。网页与 Tauri 桌面端共用正式页面；iOS 与 Android 为原生客户端，统一使用协议 3。

## 3. 按任务选择操作入口

从外部维护 Windows 安装时，可按[运行维护](OPERATIONS.zh-CN.md)选择启动、停止或查看状态。先用独立 Tauri 客户端完成首次安装和初始化。安装器读取该部署记录，将发行内容原位同步到内嵌运行时。[安装器原位同步](../scripts/installation/install.mjs#L198-L201)

| 发起位置 | 交付路径 |
| --- | --- |
| 外部 IDE，调试网页 | 在源码根目录运行 `npm run release:web`，把工作区构建同步到已有 Tauri 运行时，在正式入口看效果。 |
| 外部 IDE，定稿发行 | 同步原生端和必要的桌面改动，递增版本并推送。GitHub Actions 从同一提交构建。需要 Windows 本机发行包时，使用[客户端发行命令](CLIENT_RELEASES.zh-CN.md#2-版本递增与-windows-本地发布)。 |
| Summon 自研群 | 在源码仓库完成修改、递增发行版本并推送，由 Actions 构建，使用独立客户端的“安装更新”完成升级。这样发起任务的进程可以先退出，安装器排空时不会等它部署自己。 |

## 4. 延伸参考

- 首次安装、看门狗配置、排空续接与故障定位：[运行维护](OPERATIONS.zh-CN.md)
- 各端单独构建、GitHub Actions 与签名配置：[客户端发行与更新](CLIENT_RELEASES.zh-CN.md)
- 仅修改文档时直接交付，无需运行构建、部署或客户端打包命令。
