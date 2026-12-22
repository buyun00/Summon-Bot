<div align="center">

<img src="web/frontend/icons/icon-192.png" alt="Summon Bot" width="88" />

# Summon Bot

English | [简体中文](README.zh-CN.md)

**A group of AI assistants working on your computer**

[![Source and docs checks](https://github.com/buyun00/Summon-Bot/actions/workflows/source-checks.yml/badge.svg?branch=main)](https://github.com/buyun00/Summon-Bot/actions/workflows/source-checks.yml)
[![End-to-end replay](https://github.com/buyun00/Summon-Bot/actions/workflows/replay.yml/badge.svg?branch=main)](https://github.com/buyun00/Summon-Bot/actions/workflows/replay.yml)

[Download](https://github.com/buyun00/Summon-Bot/releases) · [Why this design](docs/DESIGN_DECISIONS.md) · [Documentation](#docs)

</div>

- **[Four clients, one local agent runtime](docs/CLIENT_ARCHITECTURE.md).** Start a task on the web or Tauri desktop app and steer it from native iOS (SwiftUI) or Android (Compose). Your computer keeps the session running.
- **[92.19% input token cache hit rate](docs/REAL_WORLD_CASES.md#measured-host-telemetry--prompt-cache-sample).** Measured on one host across 4,118 successful calls with complete cache data from model providers.
- **[HTTP Secret Broker](docs/SECURITY_ARCHITECTURE.md#outbound-http-broker).** Compatible tools get a session token. The local broker adds the real API key when it forwards the request.

## Getting started

1. Install the Windows x64 or Apple Silicon Mac desktop app from [GitHub Releases](https://github.com/buyun00/Summon-Bot/releases). The Tauri client includes the local runtime.
2. Connect a chat model in settings using a Codex or Grok subscription or a model API. For project work, enable a local engine and authorize the relevant workspace.
3. State the goal in the main room and attach the source material. An ongoing discussion can become a focus topic and later a project.
4. To pick up work on your phone, install the Android APK or join [iOS TestFlight](https://testflight.apple.com/join/quWXakuV). Choose your paired online computer through the Relay Hub.

The selected computer hosts room records, workspaces and execution. Cloud models receive context needed for requests. See [operations](docs/OPERATIONS.md) for data directories, relay settings and credentials.

## How a job moves through a room

Ask a developer in the room to turn a battle report into a web page. Keep discussing the next chapter with a designer, then add “Split it by season and send the first one as soon as it’s ready.” Summon coordinates the team, passes the change to the active session and brings results back to chat.

**Establish ownership.** Summon can invite an existing specialist or create a lasting role. Members decide independently when to help and can challenge a decision directly.

[![Battle report, part one. Summon invites a level designer.](docs/assets/readme-story-1-en.svg)](docs/assets/readme-story-1-en.svg)

**Keep talking during execution.** Research, progress checks and staffing have separate contexts. Main chat can use Pi, Codex, Claude Code, Antigravity, Grok Build or OpenCode and pass updates to the original job.

[![Battle report, part two. Members contribute evidence and steer ongoing work.](docs/assets/readme-story-2-en.svg)](docs/assets/readme-story-2-en.svg)

**Keep results with their evidence.** Discussions, annotations and deliverables can stay in the room workspace while code stays in the attached project. For repeated comparisons, ask a Bot to build a [room canvas](docs/ROOM_CANVAS.md).

[![Battle report, part three. Deliver in stages and retain reusable experience.](docs/assets/readme-story-3-en.svg)](docs/assets/readme-story-3-en.svg)

The illustrations show an example workflow. The [openGym and TeslaMate case studies](docs/REAL_WORLD_CASES.md) document a correction to a storage assumption and trip notifications over several days.

<details>
<summary>More examples · Web projects, server maintenance, parallel development and travel</summary>

[![Dividing and delivering a web project](docs/assets/readme-scene-1-en.svg)](docs/assets/readme-scene-1-en.svg)

[![An operations specialist suggests preserving evidence before restart](docs/assets/readme-scene-2-en.svg)](docs/assets/readme-scene-2-en.svg)

[![Discussing a new requirement during parallel work](docs/assets/readme-scene-3-en.svg)](docs/assets/readme-scene-3-en.svg)

[![Steering a travel plan and receiving files as they finish](docs/assets/readme-scene-4-en.svg)](docs/assets/readme-scene-4-en.svg)

[![Web, desktop and the two native mobile clients](docs/assets/readme-clients-en.svg)](docs/assets/readme-clients-en.svg)

</details>

<a id="docs"></a>

## Documentation

| Topic | Guides |
| --- | --- |
| Getting started | [AI-assisted deployment](docs/DEPLOYMENT.md) · [Operations](docs/OPERATIONS.md) · [Authentication](docs/WEB_AUTH.md) · [Client updates](docs/CLIENT_RELEASES.md) |
| System design | [Design decisions](docs/DESIGN_DECISIONS.md) · [Messages and state](docs/ARCHITECTURE.md) · [Team roles](docs/SUPERBOT.md) · [Credentials and redaction](docs/SECURITY_ARCHITECTURE.md) |
| Initiative | [Attention and authority](docs/PROACTIVE_ASSISTANCE.md) · [Focus topics and shelving](docs/ATTENTION_SURFACE.md) · [Production cases](docs/REAL_WORLD_CASES.md) |
| Models and tools | [Model routing and usage](docs/MODEL_CONNECTIONS.md) · [Work engines](docs/AGENT_CONNECTION_SUPPORT.md) · [Web search](docs/WEB_SEARCH.md) · [Speed and quota](docs/INFERENCE_SPEED.md) |
| Clients | [Room canvas](docs/ROOM_CANVAS.md) · [Chat client architecture](docs/CLIENT_ARCHITECTURE.md) · [Paper avatars](docs/PAPER_AVATARS.md) |
| Development | [Development guide](docs/DEVELOPMENT.md) · [TestFlight and push](docs/IOS_TESTFLIGHT.md) · [macOS signing and notarization](docs/MACOS_SIGNING.md) |

[Contribute](.github/CONTRIBUTING.md) · [Business replays](tools/replay/README.md) · [Report an issue](https://github.com/buyun00/Summon-Bot/issues/new/choose) · [Report a vulnerability privately](https://github.com/buyun00/Summon-Bot/security/advisories/new)

## License

Summon Bot's original code and documentation are licensed under the [MIT License](LICENSE). Third-party components and assets are covered by their respective licenses.
