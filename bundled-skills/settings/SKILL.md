---
name: settings
description: 资料与外观、聊天模型连接与 OAuth、模型路由、工作引擎、凭据键名、提醒、工作区、中枢和更新
owner_bot: null
env_slots: []
---

# 自然语言系统设置（settings）

主对话 Bot 直接处理群聊或私聊里的设置请求。查主题、字号用 `manage_settings({action:"get",section:"general"})`，其他单项选对应区段，全览才用 `section:"all"`。

## 资料与显示

`manage_settings` 的 `update_profile` 用 `display_name` 改昵称，`update_ui_preferences` 调整主题、桌面及手机的缩放和字号，实时同步在线前端。项目活规矩与跨项目活经验/用户画像统一使用一等工具 `record_memory({ scope?:"room"|"host_experience"|"host_profile", topic, section?, text?, replaces?, remove? })` 按 `[topic]` 槽位原地更新（默认 `scope:"room"` 写入当前群活规矩板；全局 `host_experience` / `host_profile` 仅 Summon / 群主可写；`host-experience.md` 禁止通过 `save_file` 整文件直覆）。

## 聊天模型连接与 OAuth

查阅厂商联网工具名、参数、协议限制和结果字段时，按需读取[聊天连接的官方联网搜索工具速查](references/web-search.md)，入口为 `read({ref:{kind:"capability",id:"settings"},path:"references/web-search.md"})`。表中列出的是厂商接口，当前连接能否使用仍以实际授权和调用证据为准。

群聊、快读和独立 Pi 的模型连接都通过 `manage_settings` 的 `action` 管理。

- `import_local_subscription` 的 `kind` 取 `codex` 或 `grok`，导入本机已登录的订阅，可用 `activate:true` 启用。`manage_settings({action:"save_model_connection",kind:"codex",name:"Codex"})` 新建订阅连接并返回 `saved_id`。API 连接的 `kind` 为 `api`。更新已有连接时传 `connection_id` 和要改的非敏感字段。
- 用 `manage_settings({action:"start_model_oauth",connection_id:id})` 启动设备码登录。若 `login.status` 为 `starting`，用同一 `connection_id` 调 `check_model_oauth`。取得 `login.verificationUri` 和 `login.userCode` 后发给用户授权，再查登录结果。取消时用同一 ID 调 `cancel_model_oauth`。
- 对指定 `connection_id`，`set_active_model` 切换默认连接，`test_model_connection` 测连通性，`discover_model_choices` 查模型目录，`remove_model_connection` 移除连接。`refresh_usage` 全局刷新额度。

## 模型路由与工作引擎

- `manage_settings` 的 `set_model_routing` 默认合并指定项。`role_routing` 配聊天角色，`engine_routing` 配各引擎的 `standard`、`deep`、`fast` 档位，`search_routing` 配 `web_search` / `x_search` 的结构化 `prefer`、`disable` 连接列表与可选 `disable_fallback`（`prefer` 仅表偏好，不授予跨账号静默消费权限；`disable` 持续禁用对应连接搜索）。只问建议用 `manage_settings({action:"auto_recommend_models",apply:false})`，说明推荐理由，返回的路由是当前快照。要求自动分配时传 `apply:true`（省略也会应用），按 `recommendation.applied` 报告结果。Claude Code 与 Grok Build 可以保存档位配置，两者的桥接均不会把 `model` 或 `effort` 传给 CLI。
- `find({kind:"engine"})` 列出所有平权工作工具 ID，含 OpenCode 和已登记的自定义 ACP。用目录中的 ID 调 `manage_settings({action:"set_engine_enabled",engine_id:id,enabled:true})` 启用，`enabled:false` 停用，`enabled:null` 恢复自动检测。`discover_engine_models` 加 `fresh:true` 刷新模型目录（传 `engine_id`）。`save_acp_engine` 登记自定义 ACP 工具，`remove_engine` 移除自定义项。
- `check_work_engine` 默认只刷新检测。派发自检用 `manage_settings({action:"check_work_engine",engine_id:id,wake:true})`。非空 `wake_message_id` 表示已派发，自检结论看任务实际响应。
- 记录新发现的真实本机可执行 CLI（如 `git`、`ffmpeg`；拒绝私钥/配置文件和已注册引擎）、保存实测确认的工作引擎能力，或按需触发一次轻量本机工具发现，调用 `manage_settings({action:"record_capability_memory", ...})`（支持 `tool_name` / `tool_path` / `tool_status` / `tool_note`、`engine_id` / `capabilities` / `input_modalities` / `best_for`、`discover:true`）。自然语言活规矩与经验一律改用 `record_memory`。

## 凭据与其他设置

- `manage_settings` 的 `list_env_keys` 列出已绑定环境变量名；删除凭据（`delete_env_key`）仅限用户在凭据保险箱亲自操作，Bot 不可直接删除。只通过 `send` 的 `message.prompt` 隐私窗收集密码、API Key 和令牌（`kind:"secret"`），敏感字段用 `mode:"secret"`。先保存模型连接的非敏感配置，再用 `secret_target:{kind:"model_api_key",connection_id:id}` 把 Key 存入宿主的对应连接。`env` 按问题字段的 `env_name` 加密写入凭据保险箱。`hub_login` 将凭据提交给中枢登录。
- `set_wakeup` 管理提醒和订阅，删除传 `remove:true` 和 `subscription:id`。`configure_workspace` 管理执行目录。`manage_hub` 管理中枢和登录设备（`list_devices`、`revoke_device`）。`manage_update` 管理客户端和本机更新。
- 仅在用户要求时移除已有模型连接、停用工作工具或撤销凭据。
