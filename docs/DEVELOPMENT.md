[English](DEVELOPMENT.md) | [简体中文](DEVELOPMENT.zh-CN.md)

# Development Conventions & Workflow

Repository-wide rules live in [AGENTS.md](../AGENTS.md); explicit follow-up user instructions always take precedence.

## 1. Naming & Identity Boundaries

- Display name: `Summon Bot`; GitHub repository: `Summon-Bot`; root npm package: `summon-bot`; workspace scope: `@summon/*`; npm command prefix: `summon:*`; code type prefix: `Summon`; environment variable prefix: `SUMMON_`.
- Existing source, installation, and data paths stay in place. Desktop and Android retain their existing app IDs and signing identities. iOS uses `ios/Summon.xcodeproj` with Bundle ID `org.lin0.summon` and production APNs push.
- Client upgrades perform one-time migrations of legacy local settings, credentials, and caches, removing legacy items after success without retaining dual compatibility paths.

## 2. Standard Development & Release Workflow

The working tree is shared. Check `git status` before touching source and coordinate outstanding edits. Both development paths hand off through `main`.

| Development path | Iteration and release |
| --- | --- |
| External developer or IDE | Iterate on the web UI first. `npm run release:web` can sync workspace changes to an initialized Tauri runtime. Once the web behavior is settled, update iOS, Android and any necessary desktop code, bump the release version, commit and push. |
| Summon development room | Work on source in the repository. Bump the release version, commit and push. GitHub Actions builds the release, and the user installs it through the independent Tauri client. Local deployment and runtime control belong outside the room so it can finish its own job before shutdown. |

GitHub Actions publishes Windows, Apple Silicon macOS and Android packages from the release commit. iOS is distributed via TestFlight. Local Windows packaging by an external developer writes to `D:/Relay-Bot-data/client-releases`. A protocol change requires the matching client builds to be available before the production runtime switches. [Release workflow](../.github/workflows/client-releases.yml) · [Client releases](CLIENT_RELEASES.md)

## 3. Four First-Party Clients & Update Channels

| Client | Implementation | Update Mechanism |
| --- | --- | --- |
| Web | Standard browser app | Refresh the page after the runtime update |
| Desktop (Windows / macOS) | Tauri (`desktop-tauri`) loading formal Web UI | Auto-checks and downloads in background; click "Install Update" in the avatar menu to stop local runtime, apply update (NSIS silent install on Windows / atomic DMG replace on macOS), and relaunch |
| Android | Native Kotlin / Jetpack Compose | Foreground check, background APK download, and one-click install from the avatar menu |
| iOS | Native SwiftUI (iOS 26+) | Installed and updated via TestFlight (`Personal` internal group or public `Alpha Test` external group) |

> Because Tauri Desktop loads the formal Web UI, Web changes deployed during crafting on the host machine also appear in Desktop on refresh.

## 4. Author Host Paths & Release Sources

| Purpose | Path / Source |
| --- | --- |
| Source Git repository | `D:/Relay-Bot` |
| Windows runtime host | Tauri client with embedded `%LOCALAPPDATA%/Summon Bot/summon-runtime` |
| Formal business data (author's existing host) | `D:/Relay-Bot-data` (fresh external installs default to `%APPDATA%\Relay\data` on Windows or `~/Library/Application Support/Relay/data` on macOS) |
| Local Windows releases | `D:/Relay-Bot-data/client-releases` |
| Remote platform releases | GitHub Releases: `buyun00/Summon-Bot` |

Client downloads query `http://127.0.0.1:8787` first and fall back directly to GitHub Releases without proxying binaries through the formal server. The local release directory keeps the latest package for each target. GitHub Releases retains published installers by version starting with 0.8.5. Installers are never committed to Git or left in source `dist/`. See [Client Releases & Auto-Update](CLIENT_RELEASES.md).

## 5. Pure-Development Constraints & Delivery Discipline

- **Single formal environment**: Only `https://bot.lin0.org` (local `http://127.0.0.1:8787`) runs. Never spin up dev, test, or temporary preview servers or alternate data roots. Deliver source changes through the formal install pipeline in [Operations & Maintenance](OPERATIONS.md).
- **Local runtime and builds** use the latest version. On delivery, update live references and remove superseded local builds, configurations, obsolete docs, intermediate directories, rollback copies, and legacy compatibility branches. Data schema shifts migrate valid chats, memories, tool records, and user files once, then remove the migration code.
- **No unrequested test/hash overhead**: Unless explicitly requested by the user, do not run regression, unit, integration, browser, or live-model tests; do not write or restore tests; do not compute or compare file/directory/artifact hashes; and never gate delivery on extra verification reports.
- **Runtime & credentials**: Build and install with Node.js 24+. Reuse host private configs for model and signing credentials—never send test prompts to models or populate cleared user chat history just to inspect UI.
- **Direct error handling & truthful reporting**: Fix real build/runtime errors as they occur; report a blocker only when a concrete missing prerequisite prevents progress. Report truthfully what was changed, executed, and left pending.

## Source and documentation checks

Run these commands from the repository root with Node.js 24+, npm and Git. The two offline checks work in a fresh checkout.

| Command | Scope |
| --- | --- |
| `npm run check` | Checks tracked JS/MJS/CJS syntax, parses the JSON files, checks literal npm script entry paths relative to their package, and runs the documentation checks. |
| `npm run check:docs` | Checks Markdown links, images and HTML `href`/`src`, exact Git path spelling, heading and custom anchors, and source line ranges. Every Markdown document under `docs/` must be reachable by following links from either root README. Bundled skills, engine guides and Bot instructions use their runtime entry paths. |
| `npm run check:docs:external` | Manually checks HTTP(S) links. A confirmed 404 or 410 fails the command. Access restrictions, rate limits, timeouts and other inconclusive replies are reported separately. |

When publishing current release metadata, give each field its own line labelled `Current Summon Bot version` or `Current Summon Bot build number`. The checker compares those numbers with this checkout’s [release.json](../release.json). Dependency versions, examples and release history use their own values.

Pushes and pull requests run the offline check. Changes to npm manifests or lockfiles also run `npm ci --ignore-scripts` at the owning install root. The root lock covers `bot`, `web` and `capabilities`. Tauri and Relay have independent locks. [GitHub workflow](../.github/workflows/source-checks.yml)

End-to-end replay uses disposable Linux runners and synthetic rooms. Pushes to `main` touching runtime, replay or release files automatically run the scripted `release` suite with zero live model calls, and manual dispatch remains available for any individual case. The replay guide covers scripted cases, live Bot selection, budgets and exit codes. [End-to-end replay](../tools/replay/README.md) · [Replay workflow](../.github/workflows/replay.yml)

## Module and runtime references

The runtime reads the Chinese originals at `instructions.md`, `guide.md` and `SKILL.md`. The English editions describe the same roles and tools.

| Reference | Documents |
| --- | --- |
| Modules | [Android](../android/README.en.md) · [iOS](../ios/README.en.md) · [Web](../web/README.en.md) · [Bot runtime](../bot/README.md) · [Capabilities](../capabilities/README.md) · [Relay Hub](../relay/README.en.md) |
| Role | [EggBot role instructions](../bundled-bots/eggbot/instructions.en.md) |
| Work engines | [AGY](../bundled-engines/agy/guide.en.md) · [Claude Code](../bundled-engines/claude-code/guide.en.md) · [Codex](../bundled-engines/codex/guide.en.md) · [Grok Build](../bundled-engines/grok-build/guide.en.md) · [OpenCode](../bundled-engines/opencode/guide.en.md) |
| Platform skills | [Room messages](../bundled-skills/chatroom/SKILL.en.md) · [Files and knowledge](../bundled-skills/host-files/SKILL.en.md) · [Credentials](../bundled-skills/secrets/SKILL.en.md) · [Self-update](../bundled-skills/self-update/SKILL.en.md) · [Sessions](../bundled-skills/sessions/SKILL.en.md) · [Settings](../bundled-skills/settings/SKILL.en.md) · [Wakeups](../bundled-skills/wakeups/SKILL.en.md) · [Webhooks](../bundled-skills/webhooks/SKILL.en.md) |
