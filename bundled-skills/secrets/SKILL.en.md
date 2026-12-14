---
name: secrets
description: Encrypted local credential vault (config/vault.enc) with private input, ephemeral local HTTP Secret Broker (api_grants), structured env binding, and {{vault:<id>.<key>}} handles
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Credential vault and secure injection

Check the available `vault_index` first. It lists up to 24 entries. If the index or the entry is missing, use `find({kind:"vault",query})` to look up fields, allowed hosts, and `{{vault:<id>.<key>}}` handles by name. The handle is all you need to use a credential.

## Collect credentials

Always collect passwords, API keys, tokens, sensitive URLs, or SSH key paths through a private prompt. Use `mode:"secret"` for sensitive fields (the platform also enforces secret mode on sensitive field names automatically). Use `mode:"text"` only for non-secret information that may appear in the room receipt. **Never ask users to paste plaintext keys in chat** (the chat entrypoint blocks plaintext secrets).

```js
send({message:{
  text:"请在隐私窗填写 API Key。",
  prompt:{
    kind:"secret",
    secret_target:{kind:"vault",vault_name:"OpenAI",vault_category:"token"},
    questions:[{id:"api_key",label:"API Key",field:"api_key",mode:"secret"}]
  }
}})
```

To bind an environment variable name at the same time, use `secret_target.kind:"env"` and set `env_name` on the corresponding field in `questions[]`. All credentials are stored encrypted in `config/vault.enc` (protected by the OS keychain/DPAPI). Use the returned `vault_item` handles or `configured_keys` to reference credentials.

## Use at execution time (prefer the strongest channel)

1. **HTTP / REST APIs (preferred: `api_grants` local HTTP Secret Broker — zero plaintext exposure to child processes or work engines)**:
   Pass `api_grants` on `open_session` (supported on both `exec` and external work engines such as `codex`, `agy`, `claude-code`, `opencode`, and ACP):
   ```json
   {
     "api_grants": [{
       "alias": "openai",
       "upstream": "https://api.openai.com/v1",
       "vault": "{{vault:openai_prod.api_key}}",
       "auth": "bearer",
       "env_url": "OPENAI_BASE_URL",
       "env_token": "OPENAI_API_KEY"
     }]
   }
   ```
   Gateway mounts a session-scoped loopback proxy and injects an ephemeral grant token (`SUMMON_API_<ALIAS>_URL` / `SUMMON_API_<ALIAS>_TOKEN`, plus optional `env_url`/`env_token` aliases). Gateway swaps in the real secret only when forwarding to the allowlisted HTTPS upstream, and revokes the grant when the session exits. Supported `auth` modes: `"bearer"` (default), `"header"` (with `header_name` / `header_prefix`), `"basic"` (with `username`, which may be a `{{vault:...}}` handle), and `"query"` (with `query_param`).

2. **Non-HTTP CLIs / SDKs (structured `env` binding)**:
   Pass structured `env` on `open_session` (`exec` or external work engines) instead of splicing secrets into shell commands or script source:
   - Map form: `env: { "GH_TOKEN": "{{vault:github.token}}", "SSH_HOST": "{{vault:aliyun_ecs.host}}" }`
   - Or named-variable array: `env: ["GITHUB_TOKEN"]`
   External work engines also receive configured variables declared in their `env_slots`.

3. **One-off CLI substitution (`exec` fallback)**:
   When needed, `engine:"exec"` accepts `{{vault:<id>.<key>}}` in `input.shell`, `input.node`, `input.args`, or `input.stdin` (for example, `ssh -i {{vault:aliyun_ecs.key_path}} {{vault:aliyun_ecs.user}}@{{vault:aliyun_ecs.host}} "docker ps"`). The runner resolves values right before spawning and redacts them in real time from output streams.

Use only `{{vault:<id>.<key>}}` handles in chat, code, `SKILL.md`, and shared knowledge. Never read or print the host's `config/vault.enc`, `config/vault.key*`, `config/deployment.json`, `config/model-credentials.json`, or runtime tokens.
