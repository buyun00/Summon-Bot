[English](DEVELOPMENT.md) | [简体中文](DEVELOPMENT.zh-CN.md)

# Development Conventions & Workflow

The repository-wide rules apply to both workflows. Explicit follow-up instructions from the user take precedence. [Repository conventions in English](../AGENTS.en.md)

## 1. Naming & Identity Boundaries

- Display name: `Summon Bot`; GitHub repository: `Summon-Bot`; root npm package: `summon-bot`; workspace scope: `@summon/*`; npm command prefix: `summon:*`; code type prefix: `Summon`; environment variable prefix: `SUMMON_`.
- Existing source, installation, and data paths stay in place. Desktop and Android retain their existing app IDs and signing identities. iOS uses `ios/Summon.xcodeproj` with Bundle ID `org.lin0.summon` and production APNs push.
- Client upgrades perform one-time migrations of legacy local settings, credentials, and caches, removing legacy items after success without retaining dual compatibility paths.

## 2. Standard Development & Release Workflow

Both workflows hand off through Git `main`. Check `git status` before editing source. If the working tree contains uncommitted changes, confirm with the user before proceeding.

| Development path | Iteration and release |
| --- | --- |
| External developer or IDE | Refine the Web UI first. `npm run release:web` can sync protocol-compatible workspace changes to the initialized Tauri runtime. After finalizing Web behavior, update iOS, Android and any necessary desktop code, run `npm run release:version`, commit and push to `main`. |
| Summon development room | Edit only the source checkout. Internal sessions must never run `release:web` or `release:all`, or start or stop local services. After checking the changes, run `npm run release:version`, commit and push. Actions builds the release and the user installs it through the independent Tauri client. |

GitHub Actions publishes Windows, Apple Silicon macOS and Android packages from the release commit. iOS is distributed via TestFlight. Local Windows packaging by an external developer writes to `<SUMMON_DATA_ROOT>/client-releases`. For a protocol change, the release owner confirms that the same commit's builds are available on GitHub Releases and TestFlight before switching the production runtime. [Release workflow](../.github/workflows/client-releases.yml) · [Client releases](CLIENT_RELEASES.md)

## 3. Four First-Party Clients & Update Channels

| Client | Implementation | Update Mechanism |
| --- | --- | --- |
| Web | Standard browser app | Refresh the page after the runtime update |
| Desktop (Windows / macOS) | Tauri (`desktop-tauri`) loads the production Web UI | Checks and downloads in the background. **Install Update** in the avatar menu stops the local runtime, installs the update and relaunches. Windows uses the silent NSIS installer. macOS replaces the application bundle from the downloaded DMG. |
| Android | Native Kotlin / Jetpack Compose | Foreground check, background APK download, and one-click install from the avatar menu |
| iOS | Native SwiftUI (iOS 26+) | Installed and updated via TestFlight (default internal group `Personal`, optional external group `Alpha Test`) |

> Because Tauri Desktop loads the formal Web UI, Web changes deployed during crafting on the host machine also appear in Desktop on refresh.

## 4. Local Environment Paths & Release Sources

| Purpose | Path / Source |
| --- | --- |
| Source Git repository | Local checkout (machine overrides in gitignored `.env`, see [`.env.example`](../.env.example)) |
| Windows runtime host | Tauri client with embedded `%LOCALAPPDATA%/Summon Bot/summon-runtime` |
| Formal business data | Configured via `SUMMON_DATA_ROOT`; defaults to `%APPDATA%\Relay\data` on Windows or `~/Library/Application Support/Relay/data` on macOS |
| Local Windows releases | `<SUMMON_DATA_ROOT>/client-releases` |
| Remote platform releases | GitHub Releases: `buyun00/Summon-Bot` |

Tauri queries the local and GitHub manifests in parallel. Android queries localhost first, then GitHub. Both select the newer available build and prefer local on a tie. The Web panel compares catalogs and links directly to the selected package. Remote downloads come from GitHub, and iOS updates through TestFlight. The local release directory keeps the latest package for each target. GitHub Releases retains published installers by version starting with 0.8.5. Installers are never committed to Git or left in source `dist/`. See [Client Releases & Auto-Update](CLIENT_RELEASES.md).

## 5. Pure-Development Constraints & Delivery Discipline

- **Single formal environment**: Only the local Tauri embedded runtime (`http://127.0.0.1:8787`, with remote access through `SUMMON_HUB_URL`) runs; verify directly in Summon clients. Never spin up dev, test, or temporary preview servers or alternate data roots. Deliver source changes through the formal install pipeline in [Operations & Maintenance](OPERATIONS.md).
- **Local runtime and builds** use the latest version. On delivery, update live references and remove superseded local builds, configurations, obsolete docs, intermediate directories, rollback copies, and legacy compatibility branches. Data schema shifts migrate valid chats, memories, tool records, and user files once, then remove the migration code.
- **No unrequested test/hash overhead**: Unless explicitly requested by the user, do not run regression, unit, integration, browser, or live-model tests; do not write or restore tests; do not compute or compare file/directory/artifact hashes; and never gate delivery on extra verification reports.
- **Runtime & credentials**: Build and install with Node.js 24+. Reuse host private configs for model and signing credentials—never send test prompts to models or populate cleared user chat history just to inspect UI.
- **Direct error handling & truthful reporting**: Fix real build/runtime errors as they occur; report a blocker only when a concrete missing prerequisite prevents progress. Report truthfully what was changed, executed, and left pending.

<a id="engine-dispatch"></a>

## 6. Work engine dispatch and web search

**Choose the capabilities and evidence needed to meet the user's goal.** Work engines are a normal way to get work done. Never use fewer launches as a success metric in design, implementation or review. The main conversation may start the right engine immediately or resume an existing session for the same task. Use `pi` for independent context and `exec` for a specific command. Neither is a prerequisite for dispatch. Respect user tool choices, authorization, stop controls, privacy, budget and `pi_nesting_forbidden`.

For connection scope and evidence, see [web search](WEB_SEARCH.md). Each row describes an independent situation. There is no mandatory sequence of attempts.

| Situation | Action for the main conversation |
| --- | --- |
| The task needs in-depth research, cross-checking or workspace analysis | Delegate directly to a capable work engine and let it use its own search and research tools. Even if the chat model has web access, an initial search is optional. |
| An ordinary web query and the current chat API or subscription supports the required search | Use the current connection and model's native tool. Honor pinned connections and disabled routes. Never silently switch to another paid account. |
| A web-capable engine is available and the current model lacks web access, its native search fails or the evidence is insufficient | Within existing authorization, automatically start or resume that engine with the original question, available evidence and open questions. Users need not name an engine. |
| Neither the current model's native search nor a web-capable work engine is available | When web access is allowed, offer basic public web search for initial questions, official instructions and engine setup. Prefer a solution requiring no extra key or self-hosted service. Explain evidence gaps and never present fallback results as completed research. |

**Capability discovery.** Detect native tools when connecting APIs and subscriptions. Reassess after a connection or model change and update from provider tool declarations, actual tool events and explicit protocol errors. Track unknown, supported and unsupported states separately by connection, endpoint, protocol, model and tool. Timeouts and rate limits affect current availability only. Keep tool lists and invocation guidance in sync. A brand name, a successful chat request or generated prose alone cannot establish search support.

**Review guidance.** The platform supplies actual capabilities and availability. AI judges what the task requires and whether the evidence is sufficient. Never predict fallback quality from keywords, message length, step counts or apparent simplicity. Even a short question like “Is the local exhibition open today?” goes directly to a web-capable engine when the current model lacks search. Looking up setup instructions for a new user without an engine or native search is a suitable use of the fallback.

## Where to document a change

A guide explains what people can do, where to start and which conditions apply. For an architectural choice, use [design decisions](DESIGN_DECISIONS.md) or the relevant topic to describe the original problem, rationale, cost and remaining boundaries. Explaining why quota advice leaves acceleration on is more useful to a reader than a file-by-file change list.

Commit history preserves the sequence of edits. Keep dates, environments and measurement definitions with historical cases and operational risks next to the relevant steps. Update both language editions and use the home pages to guide readers by topic.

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
| Roles | [SuperBot architecture and built-in roles](SUPERBOT.md) · [Legacy compatibility: EggBot instructions](../bundled-bots/eggbot/instructions.en.md) |
| Work engines | [AGY](../bundled-engines/agy/guide.en.md) · [Claude Code](../bundled-engines/claude-code/guide.en.md) · [Codex](../bundled-engines/codex/guide.en.md) · [Grok Build](../bundled-engines/grok-build/guide.en.md) · [OpenCode](../bundled-engines/opencode/guide.en.md) |
| Platform skills | [Room messages](../bundled-skills/chatroom/SKILL.en.md) · [Files and knowledge](../bundled-skills/host-files/SKILL.en.md) · [Credentials](../bundled-skills/secrets/SKILL.en.md) · [Self-update](../bundled-skills/self-update/SKILL.en.md) · [Sessions](../bundled-skills/sessions/SKILL.en.md) · [Settings](../bundled-skills/settings/SKILL.en.md) · [Wakeups](../bundled-skills/wakeups/SKILL.en.md) · [Webhooks](../bundled-skills/webhooks/SKILL.en.md) |
| Design choices | [Client architecture](CLIENT_ARCHITECTURE.md) · [System design decisions](DESIGN_DECISIONS.md) |
