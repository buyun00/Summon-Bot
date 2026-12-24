---
name: host-files
description: 读写全团队共享知识库（knowledge）、跨群只读检索、授权工作区文件、Bot 独立文件夹、用户画像与平台能力文档
owner_bot: null
env_slots: []
---

# 文件空间、共享知识库与能力目录（host-files）

## 怎么用
- **Summon Bot**：
  - **三层活记忆（`record_memory`）**：单项目线上基线、生效口径与实操避坑统一用 `record_memory({ topic, section, text })`（默认 `scope:"room"`，同群与工作引擎共读，同 `topic` 原地覆盖；读全文用 `read({ ref: { kind: "room" }, path: "playbook.md" })`）；跨项目本机活经验（`host-experience.md`）与个人画像（`host-profile.md`）仅由 Summon / 群主通过 `record_memory({ scope:"host_experience"|"host_profile", topic, section, text })` 维护（`host-experience.md` 禁走 `save_file` 整文件直覆）。
  - **共享知识库（冷文档事实源）**：`find({ kind: "knowledge", query? })`、`read({ ref: { kind: "knowledge", id: "<path>" } })`、`save_file({ space: { kind: "knowledge", id: "shared" }, path: "<topic>.md", content_or_source: "..." })`——根目录只存跨项目长青手册，单项目大型专题放 `projects/<slug>/<doc>.md` 原地合并（禁存密钥，禁按轮次新建流水文件）。
  - **跨群统一检索与只读回查**。可直接用 `find({ query })`（省略 `kind` 与 `scope`）跨全部普通群（含已归档普通群）统一检索消息、文件、会话、知识库、能力、案例（`work_case`）、主张（`claim`）、待决问题（`open_question`）与视觉笔记（`visual_note`），结果附带 `coverage`（覆盖范围）、`origin`（来源群与归档状态）、`revision`、`read_args` 及跨群 `use: "reference"` 标注；也可显式指定 `kind`（`room`/`event`/`session`/`file`/`knowledge`/`capability`/`workspace`/`work_case`/`claim`/`open_question`/`tension`/`idea`）缩小范围。命中后按 `read_args` 调 `read` 回查原件或受控业务视图（支持按需读 `work_case`/`claim`/`open_question` 及时点只读 `task` 快照）。私聊（DM）、用户明确设为私密或已撤回读权的对象及真实 `private_work` 会话仍按权限隔离；只读查阅不授予跨群发言、写文件、改任务、改工作区或唤醒权限，跨群材料仅作参考由 AI 自行判断适用性。
  - **能力文档**。用 `find({ kind: "capability" })` 查目录，`read({ ref: { kind: "capability", id } })` 读正文。新建或更新自己有权维护的自定义能力时用 `save_file({ space: { kind: "capability", id }, path: "SKILL.md", content_or_source: "..." })`。
  - **自身空间与用户画像**：`read` / `save_file` 读写自身目录（`instructions.md`、`skills/`、`scripts/`、`.local/memory/`，其中 `.local/memory/` 仅留极薄个人工作断点，不堆单轮流水账）；跨群用户画像 `{ kind: "user", id: "user" }, path: "host-profile.md"` 与本机活经验 `host-experience.md` 均支持 `read`。
  - **双工作区文件**。每个群默认自带**群默认工作区**（`ws-room-<群ID>`，`docs/`、`refs/`、`artifacts/`，存放本群 Summon 协作文档、参考资料与临时产出；`docs/` 下的现成文档会自动生成路径与标题薄索引注入上下文 `room_workspace_docs`），并可按需挂载 0 至多个**附属项目工作区**（仅放干净项目代码与工程资产）。`find({ kind: "workspace", scope: { kind: "room", id } })` 列出本群双工作区，`find({ kind: "workspace" })` 列出宿主机已登记的项目工作区；可读所选工作区，返回 `write: true` 时可用 `save_file` 写入或从另一工作区直接拷贝（`content_or_source: { source: { kind: "workspace", id }, path }`）。`open_session` 同时向 Pi 与工作引擎挂载开放双工作区，也支持传 `"room"` 或合法的本机绝对目录路径切换 `cwd`。
- **工作引擎**启动时同时开放双工作区：群默认工作区路径位于 `SUMMON_ROOM_WORKSPACE`（非代码文档/截图/临时产出一律放此目录，勿污染代码仓），主附属代码工作区位于 `SUMMON_CODE_WORKSPACE`（全部附属/挂载清单位于 `SUMMON_ATTACHED_WORKSPACES` / `SUMMON_MOUNTED_WORKSPACES`）。当前群的项目活规矩自动挂载于 `SUMMON_PROJECT_MEMORY_FILE`，全局薄索引位于 `SUMMON_KNOWLEDGE_INDEX_FILE`，能力正文相对 `SUMMON_CAPABILITIES_DIR` 为 `<id>/SKILL.md`，共享文档相对 `SUMMON_KNOWLEDGE_DIR` 为 `<path>`。PowerShell 用 `$env:SUMMON_ROOM_WORKSPACE`、`$env:SUMMON_CODE_WORKSPACE`、`$env:SUMMON_PROJECT_MEMORY_FILE`、`$env:SUMMON_KNOWLEDGE_INDEX_FILE`、`$env:SUMMON_CAPABILITIES_DIR`、`$env:SUMMON_KNOWLEDGE_DIR`。POSIX shell 用对应 `$SUMMON_*` 变量。

## 当前边界
- 平台受保护目录（`config/`、`memory/` 等内部状态与凭据目录）不可作为工作区或脚本执行目录，不可写入密钥或篡改运行时内部文件。
