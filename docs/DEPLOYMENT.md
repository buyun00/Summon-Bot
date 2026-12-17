[English](DEPLOYMENT.md) | [简体中文](DEPLOYMENT.zh-CN.md)

# AI-Assisted Deployment Guide

This guide is written for AI coding assistants operating on the repository and host machine. Review repository conventions first, then pick the matching entrypoint for start/stop, Web crafting, or full release. Refer to [Operations & Maintenance](OPERATIONS.md) and [Client Releases & Auto-Update](CLIENT_RELEASES.md) for installation and packaging details.

## 1. Ready-to-Use Prompt for AI Assistants

```text
Please deploy or update Summon Bot.

Read AGENTS.en.md, docs/DEVELOPMENT.md, docs/DEPLOYMENT.md,
docs/OPERATIONS.md, and docs/CLIENT_RELEASES.md first, then inspect the current source tree and existing installation.
Only touch files owned by this task and preserve any other in-progress work.

Keep the repository's single formal environment, install root, and data root, preserving valid chats,
memories, tool records, and user files. Read existing private configs whenever credentials are needed—
never write secrets into source code, chat replies, logs, or commits.

Identify where this work is running. An external IDE can sync web changes to an existing Tauri installation.
A Summon development room hands off through the source repository. Push the release commit, let GitHub Actions build it,
and use the separately installed desktop client to install the update. Actions publishes the Windows, macOS and Android
packages and distributes iOS through TestFlight.

Perform only the builds, configuration, and restarts strictly required by this task—never start separate
dev or preview servers. Respect repository rules against running/writing tests or computing hashes unless
explicitly requested. Fix real errors directly and report exact modified files, deployment status, and artifacts.
```

## 2. Deployment Targets

| Purpose | Location |
| --- | --- |
| Source repository | Local checkout (machine overrides in gitignored `.env`, see [`.env.example`](../.env.example)) |
| Windows runtime host | The installed Tauri client embeds `%LOCALAPPDATA%/Summon Bot/summon-runtime` |
| Formal business data | Defaults to `%APPDATA%\Relay\data` (Windows) or `~/Library/Application Support/Relay/data` (macOS); override via `SUMMON_DATA_ROOT` |
| Local Windows releases | `<SUMMON_DATA_ROOT>/client-releases` |
| Remote client releases | GitHub Releases: `buyun00/Summon-Bot` |
| Relay Hub for remote pairing | Injected via `SUMMON_HUB_URL` (local `.env` or GitHub Actions variable), or entered in the client sign-in UI |
| Relay Hub HTTPS certificate | Provisioned and renewed automatically via your reverse proxy (e.g. Caddy / Nginx with Let's Encrypt) |
| Local client loopback URL | `http://127.0.0.1:8787` |

- Fresh installs from GitHub Releases automatically store data under the standard user profile directory. To point a host at a custom data root or default Relay Hub URL, copy [`.env.example`](../.env.example) to `.env` or set `SUMMON_DATA_ROOT` / `SUMMON_HUB_URL` in the environment.

- Requires Node.js 24+; Windows builds must avoid Node builds affected by the Windows libuv TCP keepalive bug (see [Operations · Releases & Upgrades](OPERATIONS.md#2-releases--upgrades)). Dependencies are pinned by `package-lock.json` (`npm ci` from the repo root when needed).
- Model connections and purpose routing tables live in `config/model-connections.json`, managed model credentials live in `config/model-credentials.json`, and environment-bound or custom secrets are encrypted in `config/vault.enc` (legacy plaintext `vault.json` / `runtime.env` files migrate automatically on first upgrade startup; see [Security & Credentials Architecture](SECURITY_ARCHITECTURE.md)). Local Codex/Grok imports reference their auth files directly without copying secrets into chat or source. Client signing credentials stay in existing host private configs and preserve existing app IDs.
- After first startup, configure model connections, purpose tables, execution connections, Bots, and rooms in Web settings. Web and Tauri Desktop share the formal UI; iOS and Android are native Protocol 3 clients.

## 3. Task Entrypoints

For external maintenance of a Windows installation, choose the start, stop or status action in [Operations](OPERATIONS.md). Install and initialize the standalone Tauri client first. The installer reads that deployment record and syncs the release into the embedded runtime. [In-place installation](../scripts/installation/install.mjs#L198-L201)

| Where the change originates | Delivery path |
| --- | --- |
| External IDE, web iteration | Run `npm run release:web` from the source root to sync the workspace build to the existing Tauri runtime and view it at the production entry point. |
| External IDE, finalized release | Sync native clients and necessary desktop changes, bump the version and push. GitHub Actions builds the same commit. For a local Windows release, use the [client release commands](CLIENT_RELEASES.md#2-versioning--local-windows-release). |
| Summon development room | Edit the source repository, bump the release version and push. Actions builds the clients. Install the update from the separately installed desktop app so the dispatching job can finish before the installer drains the runtime. |

## 4. Further Reading

- First-time installation, watchdog setup, drain resumption, and diagnostics: [Operations & Maintenance](OPERATIONS.md)
- Individual platform builds, GitHub Actions, and signing: [Client Releases & Auto-Update](CLIENT_RELEASES.md)
- Documentation-only changes are delivered directly without running build, deployment, or packaging commands.
