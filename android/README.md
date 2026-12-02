[English](README.en.md) | 简体中文

# Summon Bot Android

原生 Android 客户端使用 Compose，通过协议 3 经中转 Hub 登录并连接已配对的在线电脑节点（默认 Hub 地址见根目录 `release.json`）。

支持群聊、@ 成员、回复、附件、资料引用和置顶，以及 Bot 设置、基础关注、订阅与提醒。执行会话和内部对话根据服务实际返回的目标提供输入、输出、停止与恢复。设置包括模型连接、执行目录和宿主额度。升级期间保留本机草稿、附件和待确认发送，重试先查询同一 clientId。

正式 APK 默认由 GitHub Actions 从已推送代码打包并发布到 GitHub Releases，沿用现有签名身份。必要时仍可在仓库根目录手动构建和发布：

```sh
npm run release:android -- --publish
```

版本统一读取根目录 `release.json`，固定签名保存在正式主机的私有配置和 GitHub Actions Secrets 中。检查与下载先查设备本机发行物，缺少时直接使用 GitHub Releases，不再经过正式主机的安装包目录。应用前台检查新版，设置中可下载 APK 并交给系统确认安装。完整发布流程见 [客户端发行与更新](../docs/CLIENT_RELEASES.zh-CN.md)。

访问令牌保存在加密存储中。HTTP 只接受 `localhost`、无点主机名和 `.local`，与 iOS 的本地网络例外一致。

工作台菜单的“Token 统计”同步提供日期筛选、Bot/单聊/群聊排行、来源/模型/每日汇总、逐次调用及供应商截图用量对照。截图总量与本机留存明细分开显示，缺失数据不分摊到 Bot，也不用于推算全天缓存命中率。
