<div align="center">

<img src="web/frontend/icons/icon-192.png" alt="Summon Bot" width="88" />

# Summon Bot

**English** &nbsp;|&nbsp; [简体中文](README.zh-CN.md)

**An all-around AI team living on your workstation—built to orchestrate hundreds of heavy work sessions and run your daily life**

[![Release](https://img.shields.io/github/v/release/buyun00/Summon-Bot?filter=client-v%2A&sort=date&display_name=tag&label=Release&color=2563eb)](https://github.com/buyun00/Summon-Bot/releases/latest)
[![Clients: macOS · Windows · iOS · Android · Web](https://img.shields.io/static/v1?label=Clients&message=macOS%20%C2%B7%20Windows%20%C2%B7%20iOS%20%C2%B7%20Android%20%C2%B7%20Web&color=0ea5e9)](docs/CLIENT_RELEASES.md)
[![iOS: TestFlight](https://img.shields.io/static/v1?label=iOS&message=TestFlight&color=0284c7)](https://testflight.apple.com/join/quWXakuV)
[![Engines: Codex · Claude Code · Pi · OpenCode](https://img.shields.io/static/v1?label=Engines&message=Codex%20%C2%B7%20Claude%20Code%20%C2%B7%20Pi%20%C2%B7%20OpenCode&color=4f46e5)](docs/AGENT_CONNECTION_SUPPORT.md)
[![License: MIT](https://img.shields.io/static/v1?label=License&message=MIT&color=10b981)](LICENSE)

[Website](https://summon.jiayan.ink/)&nbsp;· &thinsp;[Download](https://github.com/buyun00/Summon-Bot/releases)&nbsp;· &thinsp;[Why&nbsp;this&nbsp;design](docs/DESIGN_DECISIONS.md)&nbsp;· &thinsp;[Design&nbsp;Highlights](#design-highlights)&nbsp;· &thinsp;[Comparisons](#comparisons)&nbsp;· &thinsp;[Documentation](#docs)

</div>

https://github.com/user-attachments/assets/03e7eef5-0a19-444d-b866-2bedc27d56b2

Summon Bot puts an <strong>[all-around AI team](docs/ONBOARDING_AND_HELP.md)</strong> right on your primary workstation. [Every Bot](docs/PAPER_AVATARS.md) is a long-term teammate with lasting domain memory that collaborates within and across rooms, inspects primary source files, and catches each other’s mistakes—far beyond prompt-swapped cyber cosplay.

Nor does it sit idle waiting for every prompt: powered by a built-in <strong>[Tension System](docs/PROACTIVE_ASSISTANCE.md)</strong>, the team separates *what to investigate*, *what to execute*, and *when to interrupt you*—burning zero tokens when nothing changes, yet proactively following through or running isolated idle experiments within your <strong>revocable standing mandate</strong> and knocking only when there is a real result.

With real-time sync across native <strong>iOS, Android, desktop, and web</strong>, you can steer your workstation from your phone on the go—or from any lightweight computer with zero AI or dev tools installed—just as if you were sitting right in front of it. Whenever chat bubbles aren’t enough, unfold a <strong>custom interactive Room Canvas</strong> to host your own mini-tools side by side with the conversation—handling everything from workouts and weekend plans to dozens or hundreds of parallel heavy coding sessions in one workspace.

---

<a id="design-highlights"></a>

## Why Summon Feels Nothing Like a Traditional Agent Panel

### 1. Hop in the Back Seat & State Your Goal: The Cybercab Experience

Most agent clients dump model pickers, reasoning dials, node graphs, and raw terminal logs onto your screen before you even start working. Summon follows a <strong>Cybercab</strong> philosophy: model routing, reasoning-effort escalation, and multi-account quota balancing stay under the hood. Just state your goal in chat—staffing and orchestration drive themselves.

[![1. Hop in the Back Seat & State Your Goal: The Cybercab Experience](docs/assets/readme-highlight-1-cybercab-en.svg)](docs/assets/readme-highlight-1-cybercab-en.svg)

<br>

### 2. Teammates That Inspect Code & Push Back—Without Token-Burning Chat Storms

Bots here aren’t polite role-play actors trading compliments. They hold lasting specialist roles, inspect primary code, and directly challenge flawed upstream assumptions. Deterministic bookkeeping, 1-second `Fast-Read` triage, and silent handoffs <strong>deliver real peer review without runaway chat loops burning your tokens</strong>. In the openGym case, 22 of 43 Bot messages (51%) were internal `details` handoffs only.

[![2. Teammates That Inspect Code & Push Back—Without Token-Burning Chat Storms](docs/assets/readme-highlight-2-teamwork-en.svg)](docs/assets/readme-highlight-2-teamwork-en.svg)

<br>

### 3. Chat Separated from Heavy Execution: Steer Mid-Flight from Any Device

Main chat stays responsive for decisions while Codex, Claude Code, and Pi hold live project context in the background—steerable from your phone or a bare browser. Mid-build, ask for progress or add “Split by season and ship the first part”—<strong>status checks return instantly while changes land in the active worker session with versioned diffs, never restarting from scratch</strong>.

[![3. Chat Separated from Heavy Execution: Steer Mid-Flight from Any Device](docs/assets/readme-highlight-3-separation-en.svg)](docs/assets/readme-highlight-3-separation-en.svg)

<br>

### 4. Custom Split-Pane Room Canvas: All Your Mini-Tools in One Room

Chat timelines capture decisions well, but comparing twelve drafts or tracking daily workouts needs a stable surface. Any room can open a sandboxed <strong>Room Canvas</strong> on the left—hosting review boards, comparators, fitness trackers, or trip planners—while keeping a resizable chat pane on the right so every room becomes a custom micro-app.

[![4. Custom Split-Pane Room Canvas: All Your Mini-Tools in One Room](docs/assets/readme-highlight-4-canvas-en.svg)](docs/assets/readme-highlight-4-canvas-en.svg)

<br>

### 5. Tension-Driven Initiative (L1 → L5): Silent When Idle, Proactive Within Your Bounds

Most tools either wait passively forever (L1) or run blind cron loops that burn tokens and spam logs when nothing changed. Summon’s built-in <strong>[Tension System](docs/PROACTIVE_ASSISTANCE.md)</strong> decouples <strong>Understanding</strong> (worth checking?), <strong>Action</strong> (authorized to act?), and <strong>Interaction</strong> (worth interrupting you?): code diffs changes first so empty days trigger zero autonomous model calls, and ten Bots seeing one event share a single lookup. It scales smoothly from deferred follow-through (L3) to spotting recurring rework across rooms (L4) and running isolated experiments with spare idle quota inside your <strong>revocable standing mandate</strong> (L5)—yielding immediately to foreground chat and knocking only with real findings.

[![5. Tension-Driven Initiative (L1 → L5): Silent When Idle, Proactive Within Your Bounds](docs/assets/readme-highlight-tension-en.svg)](docs/assets/readme-highlight-tension-en.svg)

<br>

### 6. Smarter Over Time Without Getting Pricier: 3-Tier Living Memory & 92.19% Cache Hit Rate

Three-tier scoped memory (global profile × room playbook × specialist skills) and idle background dreaming (`RoomDreamer`) distill daily chats into lasting preferences and project playbooks, while reference docs stay indexed on demand instead of bloating context. Paired with tension-aware topic shelving and strict prefix locking, it delivers a <strong>92.19% measured input cache hit rate across 4,118 calls</strong>.

[![6. Smarter Over Time Without Getting Pricier: 3-Tier Living Memory & 92.19% Cache Hit Rate](docs/assets/readme-highlight-5-memory-cache-en.svg)](docs/assets/readme-highlight-5-memory-cache-en.svg)

<br>

### 7. Working on Your Own Machine: Credential Proxy, Mandates & Stage Confirmations

When a request goes through the local `HTTP Secret Broker`, the tool receives a temporary token and the proxy adds the real key before forwarding; a tool given a key directly through an environment variable can read it. Autonomous exploration requires a user-confirmed <strong>revocable standing mandate</strong> (pause or revoke anytime), while discussion-only mode and stage confirmations remind the team to check authorization without hard-blocking writes.

[![7. Working on Your Own Machine: Credential Proxy, Mandates & Stage Confirmations](docs/assets/readme-highlight-6-security-en.svg)](docs/assets/readme-highlight-6-security-en.svg)

---

<a id="comparisons"></a>

## How Summon Compares to Other AI Agents & Workspaces

Great coding CLIs and cloud assistants already exist—Summon connects workstation-grade execution with zero-knob daily companionship:

| Dimension | Summon&nbsp;Bot | Codex&nbsp;/&nbsp;CC ADEs | Orca & Agent IDEs | Muse&nbsp;&amp;&nbsp;Cloud PAs | OpenClaw / OpenBot |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Surface** | **Cybercab chat + Room Canvas** | Isolated CLI/IDE sessions | Tiled terminals + Worktrees | Walled vendor cloud VM | 1-pipe bot / turn-passing |
| **Scope** | **100+ heavy builds + daily life** | Single-repo coding only | Dev tickets & PRs only | Web errands; cut off from PC | Context soup or cloud lock |
| **Teamwork** | **1s silent triage + peer objection** | Manual human copy-paste | Top-down router; passive subs | Single agent + sentinel | Manual JSON or noisy turns |
| **Initiative** | **3 tensions · L1–L5 · 0 idle calls** | Passive L1; stops on close | Ticket-driven; no discovery | Light cloud nudges only | Blind cron loops & log spam |
| **Memory** | **3-tier Dreamer · 92.19% cache** | Per-session window only | Static Markdown notes | Closed cloud & locked tiers | Compaction amnesia |
| **Security** | **HTTP proxy + stage reminders · MIT** | Terminal prompts block away | MIT · broad host trust | Proprietary SaaS | Blanket consent / Non-comm |

### 1. Compared with Direct Conversational ADEs (Codex / Claude Code)

Codex and Claude Code are powerhouse execution engines—Summon orchestrates them directly under the hood rather than replacing them. Yet running four or five ADE sessions directly turns <strong>you into a human switchboard</strong>—copying schemas between windows, babysitting prompts, and stuck at strictly <strong>passive L1</strong> where deferred follow-ups and cross-session gaps vanish the moment a terminal closes. Summon wraps them in a <strong>cross-device group chat cabin backed by the Tension System</strong>: persistent specialists split tasks, align dependencies, keep open commitments alive until conditions are ready, inject mid-flight revisions with versioned diffs, and let you approve gates from your phone.

[![1. Compared with Direct Conversational ADEs (Codex / Claude Code)](docs/assets/readme-cmp-1-ade-en.svg)](docs/assets/readme-cmp-1-ade-en.svg)

<br>

### 2. Compared with Multi-Agent Orchestrators (Orca)

Tools like Orca tile multiple CLI terminals, Git worktrees, diffs, and issue boards across your monitor—powerful for terminal enthusiasts, but still a <strong>ticket-driven developer cockpit under a top-down coordinator</strong> where one misread spec sends passive sub-agents down the wrong path, nothing discovers problems unless you file a ticket, and daily life tasks feel out of place. Summon trades terminal clutter for <strong>zero-knob chat + on-demand Room Canvases</strong>, and pairs <strong>flat peers with independent source-code objection rights</strong> alongside <strong>idle tension reflection</strong> that spots recurring cross-project rework and proposes verified experiments on its own.

[![2. Compared with Multi-Agent Orchestrators (Orca)](docs/assets/readme-cmp-2-orca-en.svg)](docs/assets/readme-cmp-2-orca-en.svg)

<br>

### 3. Compared with Cloud Personal Agents (Meta Muse)

Consumer cloud PAs like Meta Muse run inside vendor-hosted cloud VMs locked to proprietary model tiers. Their proactive nudges stay trapped in light web errands—because they are cut off from your workstation, <strong>they cannot touch your private repos, local toolchains, intranet services, or the Codex and Claude subscriptions you already pay for</strong>, leaving real work on your shoulders. Summon stays <strong>100% local-first on your machine with BYO subscriptions</strong>: its <strong>Tension System</strong> stays silent when nothing changes, then wakes to pair proactive weekend planning with isolated local sandbox benchmarks on spare idle quota—reporting back only once real results are ready.

[![3. Compared with Cloud Personal Agents (Meta Muse)](docs/assets/readme-cmp-3-pa-en.svg)](docs/assets/readme-cmp-3-pa-en.svg)

<br>

### 4. Compared with Persistent Bot Projects (OpenClaw, GrokBot, OpenBot)

Within the persistent-bot space, Summon resolves two recurring traps: unlike single-pipe desktop assistants such as <strong>OpenClaw</strong>—where errands, blind cron polling, and code edits collide in one window until compaction forgets your rules unless you hand-wire JSON files—Summon natively evolves <strong>Hub → Focus → Project rooms</strong> backed by `RoomDreamer` 3-tier memory and <strong>three-tension scheduling (zero autonomous calls when nothing changed + revocable standing mandates)</strong>. And unlike <strong>GrokBot</strong> (locked to xAI cloud VMs) or <strong>OpenBot</strong> (kanban + text turn-passing, broad one-time consent, and Polyform Non-Commercial restrictions), Summon ships <strong>silent Fast-Read triage [openGym: 22 of 43 Bot messages were internal handoffs only (51%)], 92.19% cache reuse, native 4-platform apps + Room Canvas, temporary tokens via `HTTP Secret Broker`, stage reminders, and a clean MIT license</strong>.

[![4. Compared with Persistent Bot Projects (OpenClaw, GrokBot, OpenBot)](docs/assets/readme-cmp-4-bots-en.svg)](docs/assets/readme-cmp-4-bots-en.svg)

---

<a id="docs"></a>

## Documentation

| Topic | Guides |
| --- | --- |
| Getting started | [AI-assisted deployment](docs/DEPLOYMENT.md) · [Operations](docs/OPERATIONS.md) · [Authentication](docs/WEB_AUTH.md) · [Client updates](docs/CLIENT_RELEASES.md) |
| System design | [Design decisions](docs/DESIGN_DECISIONS.md) · [Messages and state](docs/ARCHITECTURE.md) · [Team roles](docs/SUPERBOT.md) · [Credentials and redaction](docs/SECURITY_ARCHITECTURE.md) |
| Initiative | [Attention and authority](docs/PROACTIVE_ASSISTANCE.md) · [Focus topics and shelving](docs/ATTENTION_SURFACE.md) · [Production cases](docs/REAL_WORLD_CASES.md) |
| Models and tools | [Model routing and usage](docs/MODEL_CONNECTIONS.md) · [Work engines](docs/AGENT_CONNECTION_SUPPORT.md) · [Web search](docs/WEB_SEARCH.md) · [Speed and quota](docs/INFERENCE_SPEED.md) |
| Clients | [First use and in-chat help](docs/ONBOARDING_AND_HELP.md) · [Room canvas](docs/ROOM_CANVAS.md) · [Chat client architecture](docs/CLIENT_ARCHITECTURE.md) · [Paper avatars](docs/PAPER_AVATARS.md) |
| Development | [Development guide](docs/DEVELOPMENT.md) · [TestFlight and push](docs/IOS_TESTFLIGHT.md) · [macOS signing and notarization](docs/MACOS_SIGNING.md) |

[Website](https://summon.jiayan.ink/) · [Download](https://github.com/buyun00/Summon-Bot/releases) · [Contribute](.github/CONTRIBUTING.md) · [Business replays](tools/replay/README.md) · [Report an issue](https://github.com/buyun00/Summon-Bot/issues/new/choose) · [Report a vulnerability privately](https://github.com/buyun00/Summon-Bot/security/advisories/new)

## License

Summon Bot's original code and documentation are licensed under the [MIT License](LICENSE). Third-party components and assets are covered by their respective licenses.
