[English](OPERATIONS.md) | [简体中文](OPERATIONS.zh-CN.md)

# Operations & Maintenance

On a Windows host, the installed Tauri desktop client runs `%LOCALAPPDATA%/Summon Bot/summon-runtime` with business data in the default user data folder (overridable via `SUMMON_DATA_ROOT` in `.env` or environment), serving loopback `http://127.0.0.1:8787` for the desktop client. The Relay Hub URL for remote pairing is configured via `SUMMON_HUB_URL` or entered directly in the client sign-in screen.

> **Data directory & Relay Hub config**: Fresh installs of the Tauri desktop package from GitHub Releases work out of the box using `%APPDATA%\Relay\data` on Windows and `~/Library/Application Support/Relay/data` on macOS. Set `SUMMON_DATA_ROOT` / `SUMMON_HUB_URL` (see [`.env.example`](../.env.example)) when using a custom data root or default Relay Hub. [Data root resolution](../scripts/installation/desktop.mjs) · [Default Hub URL](../web/backend/relay-connector.mjs)

## 1. Start, Stop, Status & Logs

Choose the required action from an external Windows maintenance session. Summon development rooms use the [source and release workflow](DEVELOPMENT.md).

| Action | PowerShell |
| --- | --- |
| Start | `& "$env:LOCALAPPDATA\Summon Bot\summon-runtime\Start.ps1" -DataRoot $env:SUMMON_DATA_ROOT` |
| Stop gracefully | `& "$env:LOCALAPPDATA\Summon Bot\summon-runtime\Stop.ps1" -DataRoot $env:SUMMON_DATA_ROOT` |
| Inspect status | `npm run summon:status` |

- On Windows, `Start-Hidden.vbs` and `Run.cmd` start the active release with its bundled Node runtime in the background. Closing the desktop window leaves the services running. Web and mobile access continue while the host and remote connection are available.
- The StartupHub `Summon Bot` scheduled task runs the watchdog through `Start-Hidden.vbs` and recovers exited Web or gateway processes. **Install Update** gracefully stops the runtime and watchdog, installs the Windows NSIS or notarized macOS DMG update, and relaunches. A graceful stop records the intended state. Bots, conversations, and execution sessions paused by the user remain paused across restarts.
- Local access is live as soon as the gateway and Web are ready. Web restores registered self-managed remote connectors (Tailscale / Cloudflare Tunnel) in the background and reports status via `summon:status`; remote connector failures never block local access.
- Configuration layout:
  - `config/deployment.json` (schema 4, data format 3) holds the active release root, listen addresses, `web.accessToken`, and log rotation settings.
  - `config/model-connections.json`, `config/model-credentials.json`, and the OS-key-protected encrypted vault `config/vault.enc` (see [Security & Credentials Architecture](SECURITY_ARCHITECTURE.md)): model connections, purpose routing table, API keys, and bound secret variables. Day-to-day changes are managed from Web settings.
- Primary logs live under `web/logs/`, `web/watchdog/`, and `capabilities/gateway/logs/`. Rotation can be tuned via `logs.maxFileBytes`, `logs.maxFiles`, `logs.retentionDays`, and `logs.sweepIntervalMs` in `config/deployment.json` (with per-service overrides for Web and gateway). If managed log writes fail, services keep running and report the log error in `summon:status`.

## 2. Releases & Upgrades

An external developer can sync web changes with `npm run release:web` or build a local Windows release. A Summon development room hands off through Git. The independently installed client updates from the release built by GitHub Actions. [Client releases](CLIENT_RELEASES.md)

### Windows Node Runtime Requirement

Windows release builds must use a Node 24 LTS build that fixes the libuv Windows TCP keepalive native crash (`nodejs/node#62561`); `build.mjs` explicitly rejects `24.15.0` and `25.8.0`. Use Node 24.21.0 / 24.22.1 or newer LTS. If the system Node is an affected build, set `SUMMON_RELEASE_NODE` to a clean standalone Node executable or invoke `scripts/release/cli.mjs` directly with it.

### Graceful Drain & Installation State Machine

- Installation progress is persisted in `config/installation_state.json` across 6 exclusive phases: `prepared` → `draining` → `converting` → `data_ready` → `runtime_ready` → `done`.
- The installer checks that the running instance supports draining, closes autonomous intake, and waits for in-flight calls and writes. The default drain timeout is 10 minutes and can be adjusted with `--drain-timeout-ms`.
- For a protocol change, the release owner confirms that the same commit's client builds are available on GitHub Releases and TestFlight before switching the production runtime. The standard installer can warn and continue if its client availability check fails.
- If draining times out or you interrupt it, check the progress output or `summon:status` for blocking calls or services. Rerun the release command to prepare a new build and retry the update.
- Once the new runtime starts, the installer cleans up its build staging folders. It reports cleanup failures in `cleanupPending`. `<SUMMON_DATA_ROOT>/client-releases` is managed separately by client release scripts and is never cleared by backend cleanup.

## 3. Data Storage & Clearing Chat History

- **Shared records.** `capabilities/chatroom/state.sqlite` holds rooms, members, messages, attachment references, execution sessions and platform objects. Original uploads and their metadata live under `capabilities/chatroom/attachments/<id>/`.
- **Per-Bot runtime DB**: `bots/<bot-id>/.local/state.sqlite` stores each Bot's inbox, internal conversations, call receipts, and processing cursors.
- **Token ledger.** `usage.sqlite` records model requests made by Summon and the token counts reported by the provider, grouped by purpose.
- **Reset risk.** Avoid `summon:history` on live data. The [cleanup script](../scripts/maintenance/history.mjs) imports `observeStoppedNativeWriters`, absent from the [drain module](../scripts/installation/drain.mjs), and looks for Bot databases one level above their actual `.local` directory.
