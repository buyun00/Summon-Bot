---
name: self-update
description: 通过 manage_update 检查、下载和安装本机 Summon Bot 更新（Windows x64、macOS arm64）
owner_bot: null
env_slots: []
---

# 本机自更新能力（self-update）

用 `manage_update` 管理本机安装。

- `manage_update({action:"status"})` 查看当前版本、构建号、已下载的包和上次更新回执。
- `manage_update({action:"check",expected_commit:"<sha>"})` 查询本机发行目录和 GitHub Releases。省略 `expected_commit` 可查最新版。指定提交前缀时，`commitMatched` 表示候选包匹配目标，`alreadyRunningCommit` 表示本机已运行该提交。
- `manage_update({action:"download",expected_commit:"<sha>"})` 等待下载结果再返回。预下载可指定 `source`，也可省略提交前缀。
- `manage_update({action:"install",expected_commit:"<sha>"})` 按需下载并尝试安排独立更新器，可指定 `source`、`room` 或 `force`。仅当回执为 `scheduled:true` 才告知用户即将重启并结束本回合，让更新器排空、安装和重启。恢复后结果发往 `room` 指定的群，省略时发往当前群。若为 `scheduled:false`，按返回的 `status` 说明原因。

## 安装授权

用户明确要求本机更新，包括“有新版直接更新”或“打包完自动更新”，包就绪后即可安装。若用户只问版本或 Bot 自行发现新版，用 `send` 的 `permission` 卡说明版本变化与短暂重启，获准后安装。

## Summon 内自研更新

完成源码修改并自检后，运行 `npm run release:version`，提交并推送到 `main` 触发 GitHub Actions 打包。用 `check` 和目标提交前缀查看进度，可用 `set_wakeup` 稍后再查。若本机已运行目标提交，直接告知。否则等 `commitMatched` 和 `updateAvailable` 均为真，再按上述授权与安装回执处理。
