[English](README.md) | 简体中文

# Summon Bot 运行时

平台网关从 `bot/src/runtime/bot.mjs` 加载 `BotRuntime`，沿用平台的工具定义、授权、持久化机制和宿主机资源限制。运行时随项目的托管安装启动。

每个 Bot 有独立的 SQLite 数据库，记录事件与投递、独立的等待处理、对话与运行状态、调用回执和原始对话。Bot 通过平台的 `send` 操作发出公开消息。宿主机恢复被中断的操作时，会读取原始调用标识。

Bot 的 `material_index_ref` 可以指向一个普通文件。索引中的每项声明稳定的 `id`、`revision`、`applies_to`，以及一段 `note` 或一个有权访问的 `material_ref`。需要归并的条目还可以指定 `target_ref`。收到知识写入回执或有效的显式 `no_change` 结果后，运行时才推进相应的内部消费记录。
