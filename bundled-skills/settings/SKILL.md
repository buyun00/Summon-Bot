---
name: settings
description: 通过自然语言查看与修改全套系统设置（通用资料/外观主题与缩放字号、聊天模型连接/导入本机订阅/OAuth 授权、模型分配与 AI 推荐、工作引擎启停/主引擎/分档、环境变量键名、提醒、工作区、云端中枢与自更新）
owner_bot: null
env_slots: []
---

# 自然语言系统设置（settings）

## 怎么用
用户在任意群聊或私聊里用自然语言提出查看或调整系统设置时，主对话 Bot 直接调用对应工具完成并简洁反馈结果（不要推给用户自己去点设置页面）：

1. **查看当前设置快照**：
   - `manage_settings({ action: "get", section?: "all" | "general" | "models" | "engines" | "secrets" | "wakeups" | "workspaces" | "hub" | "updates" })`
   - 一次拿到当前账号昵称、外观主题与缩放字号、聊天模型连接与额度、本机可导入订阅、模型角色分配、工作引擎状态与模型目录、已保存凭据键名等全部信息。

2. **通用设置（资料 / 外观与显示 / 画像）**：
   - 改显示名称：`manage_settings({ action: "update_profile", display_name: "..." })`
   - 改主题与显示：`manage_settings({ action: "update_ui_preferences", theme?: "system"|"light"|"dark", desktop_zoom?: 50..160, desktop_font?: 90..160, mobile_zoom?: 50..160, mobile_font?: 90..160, reset_display?: true })`（实时生效并同步至所有在线前端）
   - 改用户画像：`save_file({ space: { kind: "user", id: "user" }, path: "host-profile.md", content_or_source: "..." })`

3. **聊天模型连接与已有订阅导入**（仅用于群聊对话、快读与独立 Pi）：
   - 一键导入本机已登录订阅：`manage_settings({ action: "import_local_subscription", kind: "codex" | "grok", activate?: true })`
   - 新建/修改连接（非密钥字段）：`manage_settings({ action: "save_model_connection", connection_id?, kind: "codex"|"grok"|"api", name?, provider?, api?, base_url?, model?, thinking_level?, allow_no_key?, context_window?, max_tokens?, balance_path?, balance_field?, balance_currency?, activate? })`
   - 独立订阅 OAuth 设备码登录：`start_model_oauth`（返回授权链接和设备码，直接发给用户点开登录）→ `check_model_oauth` / `cancel_model_oauth`
   - 切换默认聊天连接：`set_active_model({ connection_id })`
   - 测试连通性 / 拉取模型目录 / 刷新额度 / 移除连接：`test_model_connection`、`discover_model_choices`、`refresh_usage`、`remove_model_connection`

4. **模型分配（聊天角色 + 工作引擎分档）**：
   - 局部或整体修改：`manage_settings({ action: "set_model_routing", role_routing?: { fast_read?, task_observer?, conversation?, pi_session? }, engine_routing?: { <engineId>: { standard?, deep?, fast? } }, primary_engine_id?, merge?: true })`
   - 一键 AI 自动分配：`manage_settings({ action: "auto_recommend_models", apply?: true })`

5. **工作引擎（本机 CLI，用于后台写代码、改文件、排障与工程任务）**：
   - 启用 / 停用 / 恢复自动检测：`manage_settings({ action: "set_engine_enabled", engine_id: "agy"|"codex"|"claude-code"|"grok-build", enabled: true|false|null })`
   - 设为默认主工作引擎：`manage_settings({ action: "set_primary_engine", engine_id })`
   - 刷新引擎可用模型列表：`manage_settings({ action: "discover_engine_models", engine_id, fresh: true })`
   - 触发引擎自检：`manage_settings({ action: "check_work_engine", engine_id, wake?: true })`

6. **本机凭据 / 提醒 / 工作区 / 云端中枢 / 更新**：
   - 查已存环境变量键名（不含值）：`manage_settings({ action: "list_env_keys" })`；删除键：`manage_settings({ action: "delete_env_key", env_name })`
   - 定时提醒与订阅增删改：`set_wakeup`（删除传 `remove: true` 与 `subscription: "<id>"`）
   - 执行目录增删改：`configure_workspace`
   - 云端中枢与登录设备：`manage_hub`（含 `list_devices` / `revoke_device`）
   - 客户端与本机更新：`manage_update`

## 安全边界
- **绝不要求用户在群聊发送明文 API Key、密码或 Token**：当新增/更换 API Key、新增环境变量凭据或登录云端中枢密码时，必须先保存非敏感配置或直接调用 `send` 附带 `prompt: { kind: "secret", secret_target: { kind: "model_api_key" | "env" | "hub_login", ... }, questions: [...] }` 弹隐私输入窗直达宿主机安全存储。
- 未经用户要求，不擅自删除已有模型连接、停用正在使用的主引擎或撤销凭据。
