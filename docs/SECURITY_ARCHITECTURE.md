English | [简体中文](SECURITY_ARCHITECTURE.zh-CN.md)

# How credentials reach a job

A credential can be needed in a script today and another job next month. Embedding it in a command leaves potential copies in history, errors and copied scripts. Models refer to `{{vault:<id>.<key>}}`. The host supplies access when a job runs.

## 1. Where plaintext is visible

The user submits credentials through private input. [SecretService](../capabilities/services/secrets.mjs) manages the vault and the gateway handles decrypted values in memory. Chat history, model input, durable memory and push previews should retain handles or redacted output.

**Processes running under the same OS account require trust.** Environment binding exposes plaintext to the selected child. External engines may forward terminal output to their providers. Redaction reduces accidental disclosure but cannot isolate arbitrary local programs. Prefer the broker for HTTP clients with configurable endpoints.

## 2. Storage, reveal and editing

1. **Single Source of Truth (`config/vault.enc`)**:
   - Encrypted at rest with `AES-256-GCM` (AAD `summon-vault-v2`) and written atomically via temp file + rename.
   - 32-byte random master key protected by native OS facilities ([vault-crypto.mjs](../capabilities/services/vault-crypto.mjs)):
     - **Windows**: Current-user DPAPI (`ProtectedData::Protect(..., CurrentUser)`) stored in `config/vault.key.dpapi`, unwrapped once at Gateway boot (falls back to `0o600` `config/vault.key` only on first-time init if DPAPI is unavailable).
     - **macOS**: macOS Login Keychain via `/usr/bin/security` (`service: org.lin0.summon.vault`, per-dataRoot account, without `-U` so existing entries are never overwritten); falls back to `0o600` key file only on first-time init in headless environments.
     - **Existing-Vault Protection**: Whenever `config/vault.enc` already exists, any failure to load the master key aborts unlock and never mints or overwrites a replacement key.
     - **Linux / other**: `config/vault.key` (`0o600`).
   - API returns `{ protection: { backend, label } }` so UI badges accurately reflect the active protection backend.
2. **Resolve environment values on demand**
   - `SecretService` resolves stored credentials without adding them globally to the gateway process environment.
   - `GET /api/secrets/env` and `DELETE /api/secrets/env/:name` operate directly on Vault fields carrying `env_name`.
3. **Least-Exposure Vault API**:
   - `GET /api/vault`: Returns `{ protection, items }`. Secret fields (`secret !== false`) return `has_value: true, masked: true, value: null`; non-secret fields return `value`.
   - `POST /api/vault/:id/reveal`: User-authenticated only (never callable by Bots); reveals a single field (`{ key }`) or single item on explicit user demand.
   - `POST /api/vault`: Supports `keep_existing: true` (or omitted `value` for existing fields) so metadata/policy updates never require revealing secrets first.
   - `manage_settings(action: "delete_env_key")`: Restricted to the host user; Bots cannot silently delete saved credentials.

## 3. Why there are two ways to provide access

A CLI that only accepts environment variables needs the value. A client with a configurable API endpoint can use a session token while a local broker adds the actual credential to outgoing requests. Keep plaintext out of source and command arguments in both cases.

### CLIs and SDKs

- `open_session` accepts top-level `env` (for all engines) and `exec` `input.env`:
  - `["VAR_NAME"]`: resolves from Vault `env_name` (or host OS env);
  - `{ OPENAI_API_KEY: "{{vault:openai_summon_bot.api_key}}" }`: binds any Vault handle directly to the child process env var;
  - `{ KEY: { vault: "item.field" } }` or `{ KEY: "EXISTING_ENV_NAME" }`.
- Plaintext is injected strictly into the spawned child process's clean environment dictionary — never entering `argv`, source code, `call.args`, or transcripts.
- Engine `env_slots` in `engine.json` resolve from `SecretService` rather than Gateway's `process.env`.

### Outbound HTTP broker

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

## 4. Why logs also need redaction

An external tool may echo a header or environment variable in an error. A value can also span two output chunks. The [redaction module](../capabilities/shared/redaction.mjs) protects existing handles, maps known values to handles or masks, then handles recognizable secret formats. This preserves reusable references across repeated processing.

Structured objects pass through `redactValue`. Process streams use `createStreamRedactor` to buffer fragments. Room messages and shared files have additional checks at write time. Diagnose issues from the grant scope, upstream host and redacted errors. Keep secrets out of chat.

[Private input and credentials](../bundled-skills/secrets/SKILL.en.md) · [Broker](../capabilities/services/secret-broker.mjs) · [Client authentication](WEB_AUTH.md)
