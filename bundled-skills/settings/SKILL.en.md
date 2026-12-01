---
name: settings
description: Read and change profile, appearance, chat connections, model routing, work engines, credential names, reminders, workspaces, the hub and updates
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# System settings from a conversation

When the user asks to inspect or change settings in a room or direct chat, the main-conversation Bot uses the corresponding tool and briefly reports the result.

1. **Inspect settings.** Use `manage_settings({ action: "get", section?: "all" | "general" | "models" | "engines" | "secrets" | "wakeups" | "workspaces" | "hub" | "updates" })`. The snapshot includes the account nickname, theme, zoom, font sizes, model connections and quotas, locally available subscriptions, model assignments, work engine status and catalogs, and stored credential names.
2. **Profile and appearance.** Change the display name with `manage_settings({ action: "update_profile", display_name: "..." })`. Change live preferences for all connected clients with `manage_settings({ action: "update_ui_preferences", theme?: "system"|"light"|"dark", desktop_zoom?: 50..160, desktop_font?: 90..160, mobile_zoom?: 50..160, mobile_font?: 90..160, reset_display?: true })`. Edit the host profile with `save_file({ space: { kind: "user", id: "user" }, path: "host-profile.md", content_or_source: "..." })`.
3. **Chat connections and subscriptions** for room conversations, fast-read and standalone Pi. Import a locally signed-in subscription with `manage_settings({ action: "import_local_subscription", kind: "codex" | "grok", activate?: true })`. Use `manage_settings({ action: "save_model_connection", connection_id?, kind: "codex"|"grok"|"api", name?, provider?, api?, base_url?, model?, thinking_level?, allow_no_key?, context_window?, max_tokens?, balance_path?, balance_field?, balance_currency?, activate? })` for non-secret fields. For a separate subscription login, use `start_model_oauth`, send the user the returned authorization link and device code, then use `check_model_oauth` or `cancel_model_oauth`. Switch the default with `set_active_model({ connection_id })`. Use `test_model_connection`, `discover_model_choices`, `refresh_usage` and `remove_model_connection` for connectivity, catalog discovery, quota refresh and removal.
4. **Model assignments.** Use `manage_settings({ action: "set_model_routing", role_routing?: { fast_read?, task_observer?, conversation?, pi_session? }, engine_routing?: { <engineId>: { standard?, deep?, fast? } }, primary_engine_id?, merge?: true })` for partial or complete changes. Request automatic allocation with `manage_settings({ action: "auto_recommend_models", apply?: true })`.
5. **Local work engines** handle background coding, file changes, diagnosis and project tasks. Use `manage_settings({ action: "set_engine_enabled", engine_id: "agy"|"codex"|"claude-code"|"grok-build", enabled: true|false|null })` to enable, disable or restore autodetection. Use `set_primary_engine` with `engine_id` to select the main engine, `discover_engine_models` with `engine_id, fresh: true` to refresh its catalog, and `check_work_engine` with `engine_id, wake?: true` to request a self-check. These are actions of `manage_settings`.
6. **Credentials, reminders, workspaces, hub and updates.** Use `manage_settings({ action: "list_env_keys" })` for names only and `manage_settings({ action: "delete_env_key", env_name })` for removal. Manage reminders and subscriptions with `set_wakeup` (delete with `remove: true` and `subscription: "<id>"`). Use `configure_workspace` for execution directories, `manage_hub` for the cloud hub and signed-in devices (including `list_devices` and `revoke_device`), and `manage_update` for client and host updates.

## Credentials and destructive changes

Never ask the user to post an API key, password or token in chat. When creating or replacing an API key, environment credential or hub password, save the non-sensitive settings first or issue a private `send` prompt using `prompt: { kind: "secret", secret_target: { kind: "model_api_key" | "env" | "hub_login", ... }, questions: [...] }`. The prompt writes to secure storage on the host. Only remove existing model connections, disable an active primary engine or revoke credentials when the user requests it.
