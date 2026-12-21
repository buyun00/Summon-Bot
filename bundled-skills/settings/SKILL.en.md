---
name: settings
description: Profile and appearance, chat connections and OAuth, model routing, work engines, credential names, reminders, workspaces, hub and updates
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# System settings from a conversation

The main-conversation Bot handles settings requests in rooms and direct chats. For theme or font size, use `manage_settings({action:"get",section:"general"})`. Select the relevant section for other settings. Use `section:"all"` only for an overview.

## Profile and display

In `manage_settings`, `update_profile` sets the nickname with `display_name`. `update_ui_preferences` updates theme, desktop and mobile zoom and font size across connected clients immediately. Update room playbooks, cross-project host experience, and host profile via the dedicated `record_memory({ scope?:"room"|"host_experience"|"host_profile", topic, section?, text?, replaces?, remove? })` tool using `[topic]` slot atomic overwrites (`scope` defaults to `"room"`; global `host_experience`/`host_profile` writes are restricted to Summon / Room Leads; whole-file `save_file` overwrites on `host-experience.md` are blocked).

## Chat connections and OAuth

To look up provider native web-search tool names, request parameters, protocol constraints, and response evidence fields, read [references/web-search.md](references/web-search.md) on demand via `read({ref:{kind:"capability",id:"settings"},path:"references/web-search.md"})`. The table records vendor interfaces; actual availability for a specific account still depends on live authorization and execution evidence.

Use these `manage_settings` `action` values for room chat, fast reads and standalone Pi.

- `import_local_subscription` imports a signed-in local subscription of `kind` `codex` or `grok`. Pass `activate:true` to activate it. `manage_settings({action:"save_model_connection",kind:"codex",name:"Codex"})` creates a subscription connection and returns `saved_id`. API connections use `kind` `api`. To edit a connection, pass `connection_id` and the non-sensitive fields to change.
- Start device login with `manage_settings({action:"start_model_oauth",connection_id:id})`. If `login.status` is `starting`, call `check_model_oauth` with the same `connection_id`. Once both `login.verificationUri` and `login.userCode` arrive, send them to the user for authorization, then check the result. To cancel, call `cancel_model_oauth` with the same ID.
- With a specific `connection_id`, `set_active_model` switches the default, `test_model_connection` checks connectivity, `discover_model_choices` lists models and `remove_model_connection` removes the connection. `refresh_usage` refreshes quotas globally.

## Model routing and work engines

- The `set_model_routing` action of `manage_settings` merges changes by default. `role_routing` maps chat roles, `engine_routing` maps each engine's `standard`, `deep` and `fast` tiers, and `search_routing` maps structured `prefer`, `disable`, and optional `disable_fallback` settings for `web_search` and `x_search` (`prefer` expresses preference only and never grants silent cross-account spend; `disable` blocks search on those connections). For advice only, use `manage_settings({action:"auto_recommend_models",apply:false})` and explain the rationale. The returned routing is the current snapshot. For automatic allocation, pass `apply:true` (also the default). Report `recommendation.applied`. Claude Code and Grok Build store tier settings, but neither bridge passes `model` or `effort` to its CLI.
- Get tool IDs from `find({kind:"engine"})`, including OpenCode and registered custom ACP tools (all tools are equal; there is no global primary engine). Enable a tool with `manage_settings({action:"set_engine_enabled",engine_id:id,enabled:true})`. `enabled:false` disables it and `enabled:null` restores autodetection. `discover_engine_models` with `fresh:true` refreshes the catalog for `engine_id`. `save_acp_engine` registers a custom ACP tool and `remove_engine` removes a custom entry.
- `check_work_engine` refreshes detection by default. Dispatch a self-check with `manage_settings({action:"check_work_engine",engine_id:id,wake:true})`. A nonempty `wake_message_id` confirms dispatch. Report the task's actual response as the self-check result.
- Use `manage_settings({action:"record_capability_memory", ...})` strictly for objective host capabilities: real executable local CLIs (`tool_name`, `tool_path`, `tool_status`, `tool_note` — rejects private keys, config files, and registered engine IDs), verified engine capabilities (`engine_id`, `capabilities`, `input_modalities`, `best_for`), or on-demand lightweight local tool discovery (`discover:true`). Use `record_memory` for room playbooks and host living experience.

## Credentials and other settings

- In `manage_settings`, `list_env_keys` lists bound environment variable names; `delete_env_key` is restricted to the host user via the Vault UI (Bots cannot delete saved credentials). Collect passwords, API keys and tokens only through a private `send` prompt in `message.prompt` (`kind:"secret"`). Set sensitive fields to `mode:"secret"`. Save the model connection's non-sensitive settings first, then use `secret_target:{kind:"model_api_key",connection_id:id}` to store its key on the host. The `env` target stores variables encrypted in the host Vault under each question's `env_name`. `hub_login` submits credentials for hub sign-in.
- `set_wakeup` manages reminders and subscriptions. Delete with `remove:true` and `subscription:id`. `configure_workspace` manages execution directories. `manage_hub` manages the hub and signed-in devices (`list_devices`, `revoke_device`). `manage_update` handles client and host updates.
- Remove existing model connections, disable a work tool or revoke credentials only when the user requests it.
