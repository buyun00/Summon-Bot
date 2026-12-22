English | [简体中文](SECURITY_ARCHITECTURE.zh-CN.md)

# Summon Bot Security & Credentials Architecture

This document defines Summon Bot's credential storage, redaction boundary, and controlled consumption architecture from first principles.

---

## 1. First Principles & Trust Boundaries

Summon Bot is a personal host-resident multi-agent runtime with four distinct trust domains:

1. **Host Owner (User)**: Sole owner of all credentials, files, and host OS identity.
2. **Host Trusted Computing Base (TCB: Gateway / `SecretService` / `SecretBroker` / `ExecRunner`)**: The only local boundary permitted to hold plaintext credential values.
3. **AI Cognitive & Persistence Plane (third-party LLM APIs, Bot transcripts, room chat history, memory/knowledge stores, push previews)**: Data leaves the host or persists across rooms/turns and must never contain plaintext secrets.
4. **Local Child Processes & External Work Engines (`exec`, `codex`, `agy`, `claude-code`, `opencode`, etc.)**: Run under the same OS user account as Gateway on a personal device, and external engines forward terminal output back to their own cloud models.

### Invariants & Honest Boundaries

- **Invariant 1 (Zero-Plaintext-in-AI)**: Plaintext secret values do not enter LLM prompts, chat history, memory/knowledge, logs, push previews, or Git; symbolic handles (`{{vault:<id>.<key>}}`) remain intact across turns and tool arguments.
- **Invariant 2 (Isolation by Construction, Not Post-hoc Scrubbing)**: Stop polluting Gateway's global `process.env` and hoping regex blacklists clean it up, and stop forcing AI agents to splice plaintext into shell/JS source and `argv`. Prefer passing secrets via **structured per-process `env` bindings** or the **local HTTP Secret Broker**.
- **Invariant 3 (Honest Storage & Least Exposure)**: Never display "encrypted local storage" while writing plaintext `vault.json` / `runtime.env`; Gateway unwraps `vault.enc` into process memory at boot for real-time redaction and injection, while client list endpoints mask secrets by default and return plaintext only on explicit per-field reveal.
- **Honest Host Boundary**: On a single-user personal machine, unsandboxed child processes running as the same OS user cannot be physically stopped by an application-level JS path blacklist. Security therefore focuses on **OS-protected at-rest encryption + outbound HTTP Secret Broker so child processes/work engines never touch raw API keys + one airtight AI-boundary redaction kernel**.

---

## 2. Three Architectural Pillars

### Pillar 1: Single Encrypted Vault (Zero `process.env` Pollution)

1. **Single Source of Truth (`config/vault.enc`)**:
   - Encrypted at rest with `AES-256-GCM` (AAD `summon-vault-v2`) and written atomically via temp file + rename.
   - 32-byte random master key protected by native OS facilities ([vault-crypto.mjs](../capabilities/services/vault-crypto.mjs)):
     - **Windows**: Current-user DPAPI (`ProtectedData::Protect(..., CurrentUser)`) stored in `config/vault.key.dpapi`, unwrapped once at Gateway boot (falls back to `0o600` `config/vault.key` only on first-time init if DPAPI is unavailable).
     - **macOS**: macOS Login Keychain via `/usr/bin/security` (`service: org.lin0.summon.vault`, per-dataRoot account, without `-U` so existing entries are never overwritten); falls back to `0o600` key file only on first-time init in headless environments.
     - **Existing-Vault Protection**: Whenever `config/vault.enc` already exists, any failure to load the master key aborts unlock and never mints or overwrites a replacement key.
     - **Linux / other**: `config/vault.key` (`0o600`).
   - API returns `{ protection: { backend, label } }` so UI badges accurately reflect the active protection backend.
2. **Eliminate `runtime.env` Dual-Write & Gateway `process.env` Pollution**:
   - `SecretService` never writes user secrets into Gateway's `process.env` and never writes plaintext `config/runtime.env` or `config/vault.json`. Legacy chat model `apiKeyEnv` configurations resolve seamlessly through `SecretService.resolveEnvValue`.
   - On upgrade startup, any legacy `config/vault.json` / `config/runtime.env` is migrated once into `config/vault.enc`: read/parse errors abort deletion of that source file, and each legacy file is unlinked only after decrypt verification confirms every migrated item ID and `env_name` is present in `vault.enc`.
   - `GET /api/secrets/env` and `DELETE /api/secrets/env/:name` operate directly on Vault fields carrying `env_name`.
3. **Least-Exposure Vault API**:
   - `GET /api/vault`: Returns `{ protection, items }`. Secret fields (`secret !== false`) return `has_value: true, masked: true, value: null`; non-secret fields return `value`.
   - `POST /api/vault/:id/reveal`: User-authenticated only (never callable by Bots); reveals a single field (`{ key }`) or single item on explicit user demand.
   - `POST /api/vault`: Supports `keep_existing: true` (or omitted `value` for existing fields) so metadata/policy updates never require revealing secrets first.
   - `manage_settings(action: "delete_env_key")`: Restricted to the host user; Bots cannot silently delete saved credentials.

### Pillar 2: Channel-Based Credential Consumption

Both `exec` and external Work Engines (`codex`, `agy`, `claude-code`, `opencode`, ACP) share two structured consumption channels:

#### Channel A: Structured `env` Binding
For CLIs, SSH, database drivers, and local SDKs requiring process environment variables.

- `open_session` accepts top-level `env` (for all engines) and `exec` `input.env`:
  - `["VAR_NAME"]`: resolves from Vault `env_name` (or host OS env);
  - `{ OPENAI_API_KEY: "{{vault:openai_summon_bot.api_key}}" }`: binds any Vault handle directly to the child process env var;
  - `{ KEY: { vault: "item.field" } }` or `{ KEY: "EXISTING_ENV_NAME" }`.
- Plaintext is injected strictly into the spawned child process's clean environment dictionary — never entering `argv`, source code, `call.args`, or transcripts.
- Engine `env_slots` in `engine.json` resolve from `SecretService` rather than Gateway's `process.env`.

#### Channel B: Local Outbound HTTP Secret Broker
For OpenAI, GitHub, Webhooks, and REST APIs — **child processes and external work engines never receive the real API key**.

- Mounted on Gateway's existing loopback server at `/api/internal/broker/:grantId/*` (already blocked from external/web/relay access by `web/backend/server.mjs` and `relay-connector.mjs`; zero extra ports).
- `open_session` accepts top-level `api_grants` (supported for both `exec` and all external work engines):
  ```json
  {
    "OPENAI": {
      "vault": "{{vault:openai_summon_bot.api_key}}",
      "upstream": "https://api.openai.com/v1",
      "auth": "bearer",
      "env_url": "OPENAI_BASE_URL",
      "env_token": "OPENAI_API_KEY"
    }
  }
  ```
  - Supports `bearer` (default), `header` (`header_name` + optional `header_prefix`), `basic`, and `query` (`query_param`).
  - Always injects `SUMMON_API_<NAME>_URL` and `SUMMON_API_<NAME>_TOKEN` (an ephemeral `summon_grant_<hex>` token), plus optional `env_url` / `env_token` aliases for drop-in SDK compatibility.
- **Security Guarantees**:
  1. Ephemeral grant token is bound strictly to the session and auto-revoked on session exit/stop/timeout/shutdown.
  2. Upstream host is pinned (HTTPS or loopback only; cross-host redirects are never auto-followed with credentials).
  3. If a Vault item specifies `http_policy.allowed_hosts`, grant issuance strictly verifies the `upstream` hostname against the allowlist.
  4. Gateway strips the fake token, injects the real credential server-side, and streams request/response bodies directly.

### Pillar 3: Unified Redaction Kernel

[capabilities/shared/redaction.mjs](../capabilities/shared/redaction.mjs) is the single source of truth for redaction and plaintext-secret detection across the entire codebase, replacing all 7 copy-pasted regex implementations.

1. **Handle-Safe Pipeline**:
   - **Step 1 (Freeze pre-existing handles first)**: Replace all pre-existing valid `{{vault:...}}` handles with collision-free sentinels (`\x00SVH<n>\x00`) before any reverse-mapping or regex runs, preventing nested mutation or `[redacted]}}` truncation (`BUG-LT-12`).
   - **Step 2 (Reverse-map into frozen sentinels)**: Replace exact run secrets outside frozen spans with their canonical `{{vault:<id>.<key>}}` handle and immediately freeze each newly inserted handle sentinel.
   - **Step 3 (Dynamic Secret Registry)**: Scrub all registered values from `SecretService.secrets()`, mtime-cached host config files (`deployment.json`, `model-credentials.json`, `relay.json`, `apns.json`), and per-run ephemeral secrets.
   - **Step 4 (High-Confidence Patterns)**: Scrub provider prefixes (`sk-`, `xai-`, `ghp_`, `gho_`, `ghu_`, `github_pat_`, `AIza`, `AKIA`, `xox*-`, `whk_`, `summon_grant_`), JWTs, PEM private keys, and literal credential assignments while sparing variable references (`$k`, `$env:X`, `process.env.X`).
   - **Step 5 (Restore handles)**: Restore all frozen sentinels back to exact `{{vault:...}}` handles.
2. **Handle-Safe Object Redaction (`redactValue`)**: Never overwrites valid `{{vault:...}}` handles under sensitive JSON keys (`api_key`, `password`, `token`, etc.).
3. **Streaming Sliding-Window Redactor (`createStreamRedactor`)**: Buffers line boundaries (or up to 2048 bytes trailing holdback, 8KB for PEM blocks, 60ms idle flush) to prevent OS pipe chunk splits from leaking into `stdout.log` / `stdoutTail`; applied uniformly across `ExecRunner` outputs, events, progress labels, and `room-work` publications. External LLM work engines (`summon-jsonl`) never expand `{{vault:...}}` handles on `steer`, `reply`, or `next`.
4. **Single Shared Wiring**: `Gateway`, `BotRuntime` (`BotEngine`, `ModelProvider`, `RoomDreamer`), `ExecRunner`, `PushService`, `Calls`, `Memory`, [AttentionField](../capabilities/platform/attention-values.mjs#L59), [LocalHistoryScanner](../capabilities/platform/history-files.mjs#L18), and `Webhooks` (inbound event payload redaction + handle-only Bot webhook management responses) all use the same kernel and live secret registry.
5. **Input Guardrails**:
   - `prompt(kind: "secret")` enforces `mode: "secret"` on sensitive field names/labels.
   - `save_file` (`knowledge` / `room` / `bot`) blocks plaintext secrets while allowing `{{vault:...}}` handles.
   - Chatroom `send()` rejects accidental user pastes of registered/high-confidence plaintext secrets (directing the user to the Privacy Input modal) and scrubs Bot outbound messages.
