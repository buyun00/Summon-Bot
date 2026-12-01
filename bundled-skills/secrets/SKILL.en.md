---
name: secrets
description: Local credential vault and private input, with vault references or named environment variables injected at execution
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Credential vault and private input

The context includes `vault_index`. Use `find({ kind: "vault", query? })` to see stored entries, field names and references of the form `{{vault:<id>.<key>}}`. Plaintext values stay out of the conversation context.

Collect new account details, passwords, URLs, tokens or SSH key paths with a private `send` prompt. Never ask the user to post them in the room. A vault prompt has the form `prompt: { kind: "secret", title: "...", secret_target: { kind: "vault", vault_name: "Entry name", vault_category: "server|account|token|url" }, questions: [{ id, label, mode: "text"|"secret", field: "key" }] }`. Use `env_name` or `kind: "env"` when an environment variable is also needed. **Save to vault** is selected by default. On submission, the platform returns a usable vault reference.

## Use in a command or script

1. The preferred method is to put `{{vault:<id>.<key>}}` directly in `shell`, `node`, `args` or `stdin` for `open_session(engine: "exec")`. For example, `ssh -i {{vault:aliyun_ecs.key_path}} {{vault:aliyun_ecs.user}}@{{vault:aliyun_ecs.host}} "docker ps"`. The runner substitutes the value before launching the process and masks it with the reference in returned output.
2. For a field bound to an `env_name`, pass an array of variable names, e.g. `["VAR_NAME"]`, in `open_session`'s `input.env`.

Keep passwords, tokens and private key contents out of chat history, source code, `SKILL.md` and shared knowledge. In a server or service access note, use the vault reference. Never read or print the host's protected `config/vault.json`, `config/runtime.env`, `config/deployment.json` or runtime tokens.
