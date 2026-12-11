---
name: host-files
description: 读写全团队共享知识库（knowledge）、跨群只读检索、授权工作区文件、Bot 独立文件夹、用户画像与平台能力文档
owner_bot: null
env_slots: []
---

# 文件空间、共享知识库与能力目录（host-files）

## 怎么用
- **Summon Bot**：
  - **三层活记忆（`record_memory`）**：单项目线上基线、生效口径与实操避坑统一用 `record_memory({ topic, section, text })`（默认 `scope:"room"`，同群与工作引擎共读，同 `topic` 原地覆盖；读全文用 `read({ ref: { kind: "room" }, path: "playbook.md" })`）；跨项目本机活经验（`host-experience.md`）与个人画像（`host-profile.md`）仅由群主/EggBot 通过 `record_memory({ scope:"host_experience"|"host_profile", topic, section, text })` 维护（`host-experience.md` 禁走 `save_file` 整文件直覆）。
  - **共享知识库（冷文档事实源）**：`find({ kind: "knowledge", query? })`、`read({ ref: { kind: "knowledge", id: "<path>" } })`、`save_file({ space: { kind: "knowledge", id: "shared" }, path: "<topic>.md", content_or_source: "..." })`——根目录只存跨项目长青手册，单项目大型专题放 `projects/<slug>/<doc>.md` 原地合并（禁存密钥，禁按轮次新建流水文件）。
  - **跨群检索**。`find({ kind: "room" })` 查群，`find({ kind: "event", query })`（省略 `scope`）和 `find({ kind: "session", query })` 查记录，命中后用 `read` 取全文。非成员可查未归档普通群中可读的消息和会话。私聊与私有工作会话按各自权限读取，发言与唤醒仍按群成员处理。
  - **能力文档**。用 `find({ kind: "capability" })` 查目录，`read({ ref: { kind: "capability", id } })` 读正文。新建或更新自己有权维护的自定义能力时用 `save_file({ space: { kind: "capability", id }, path: "SKILL.md", content_or_source: "..." })`。
  - **自身空间与用户画像**：`read` / `save_file` 读写自身目录（`instructions.md`、`skills/`、`scripts/`、`.local/memory/`，其中 `.local/memory/` 仅留极薄个人工作断点，不堆单轮流水账）；跨群用户画像 `{ kind: "user", id: "user" }, path: "host-profile.md"` 与本机活经验 `host-experience.md` 均支持 `read`。
  - **工作区文件**。`find({ kind: "workspace" })` 列出授权目录。可读所选工作区，返回 `write: true` 时可用 `save_file` 写入。`open_session` 也接受合法的本机绝对目录路径。
- **工作引擎**在当前工作区读写项目文件。当前群的项目活规矩自动挂载于 `SUMMON_PROJECT_MEMORY_FILE`，全局薄索引位于 `SUMMON_KNOWLEDGE_INDEX_FILE`，能力正文相对 `SUMMON_CAPABILITIES_DIR` 为 `<id>/SKILL.md`，共享文档相对 `SUMMON_KNOWLEDGE_DIR` 为 `<path>`。PowerShell 用 `$env:SUMMON_PROJECT_MEMORY_FILE`、`$env:SUMMON_KNOWLEDGE_INDEX_FILE`、`$env:SUMMON_CAPABILITIES_DIR`、`$env:SUMMON_KNOWLEDGE_DIR`。POSIX shell 用 `$SUMMON_PROJECT_MEMORY_FILE` 等对应变量。

## 当前边界
- 平台受保护目录（`config/`、`memory/` 等内部状态与凭据目录）不可作为工作区或脚本执行目录，不可写入密钥或篡改运行时内部文件。
