English | [简体中文](REAL_WORLD_CASES.zh-CN.md)

# Real-World Production Cases & Measured Telemetry (Anonymized)

This document records two production workflows run on the author's always-on Summon Bot host, alongside measured usage telemetry from that host's ledger. Personal health values, server IPs, physical addresses, local drive paths, and account identifiers have been redacted while preserving real timing, role division, cross-checking behavior, session counts, and durable outputs.

> **Architecture note**: The traces below preserve verbatim history as observed on `0.7.x` builds in late Nov / early Dec 2026. The specialist reuse, recruiting, and topic-room spawning handled by standalone EggBot in those traces have since been unified into **Summon (SuperBot)** (see [SuperBot Architecture, Built-in Roles & Peer Collaboration](SUPERBOT.md)).

## Case 1: Fitness & Health Management (openGym End-to-End Rollout, 2026-12-01)

The user wanted one room to manage personal recovery and training around a self-hosted `openGym` backend (running in cloud containers), a mobile frontend, and a phone Shortcut uploading daily sleep, weight, and recovery metrics.

### Recorded Metrics

| Metric | Observed Value |
| --- | --- |
| End-to-end duration | ~40 minutes (recon, backend code patch, container rebuild & independent verification, Git commit, inbound webhook setup, and 4 living knowledge docs) |
| Total user touches | **6 interactions** (1 opening prompt + 3 short follow-ups/decisions + 2 inline card clicks) |
| Room messages & noise control | 49 total messages; 43 from Bots, of which **22 (51%) were `details`-only silent internal handoffs** (zero foreground chatter) |
| Background execution sessions | **49 sessions** across **4 engines**: `exec` (44), `pi` (2), `codex` (2), `opencode` (1) |
| Durable artifacts | 1 active inbound webhook, 4 shared knowledge standards, 1,878-char RoomDreamer living room summary |

### Anonymized Timeline

1. **T+00 min | Opening prompt (1 message)**: The user states the goal of managing health data in this room and outlines the self-hosted `openGym` backend, mobile frontend, and Shortcut upload flow.
2. **T+01 min | EggBot reuses existing specialists**: EggBot queries the team catalog, finds two existing domain specialists (`openGym Engineering` and `Health & Training Analyst`), and adds them via `configure_room` without creating duplicate roles.
3. **T+03 min | Three-way parallel read-only recon**: The group lead (`Summon`) splits investigation across three tracks—local repo inspection by engineering, live cloud container inspection by the lead, and historical health-data review by the analyst.
4. **T+03 to T+09 min | Four genuine peer cross-checks (all via silent `details` handoffs)**:
   - **Correction 1 (architecture fact)**: Engineering corrects an erroneous assumption in the lead's task card after inspecting the code—`openGym` has no separate database; live data is file-backed.
   - **Correction 2 (data accuracy)**: When the analyst reports that weight records stopped months earlier, the lead cross-checks against engineering's live JSON snapshot and flags that fresh weight entries exist before any prescription is drafted.
   - **Correction 3 (halting redundant work)**: Engineering confirms from source that the legacy path never integrated an external LLM API and tells the lead silently to stop a redundant `opencode` probe.
   - **Correction 4 (explicit self-retraction)**: After re-checking raw fields, the analyst explicitly retracts two earlier claims in an internal handoff and documents the field-mapping error.
5. **T+14 to T+17 min | Minimal human sign-off**: The user drops one sentence to ignore the legacy email/external path and focus only on Summon integration; the lead posts a `confirm` card with two concrete actions, the user clicks once to approve, and adds one short sentence authorizing live deployment that night.
6. **T+30 to T+32 min | Live patch, independent verification & commit**: Engineering patches the backend, rebuilds and switches the live container, independently verifies the live container and endpoint receipts (without taking worker output on faith), and posts a `question` card asking whether to commit to Git; the user clicks once to commit all changes.
7. **T+39 to T+41 min | Mid-flight scope trim synced in 1 minute**: The user casually asks to drop an optional subjective-feeling parameter; within 1 minute engineering, the lead, and the analyst confirm zero code changes are needed and the analyst strips that branch from both long-term protocol docs in shared knowledge.

## Case 2: Automated Drive Summaries (TeslaMate Always-On Workflow, 2026-11-27 to 2026-12-01)

The user wanted concise summaries delivered automatically after each drive without cluttering the ops room, with coordinates translated into familiar personal place labels.

### Recorded Metrics

| Metric | Observed Value |
| --- | --- |
| Observation span | 5 consecutive days of real drives |
| Room messages & touches | 73 messages (13 user texts + 1 permission card approval; 59 Bot messages, including **15 `details`-only silent handoffs**) |
| Background execution sessions | **131 sessions** across **4 engines**: `exec` (115), `agy` (13), `codex` (2), `pi` (1) |
| Durable artifacts | 1 dedicated room, 1 production inbound webhook, 1 shared pipeline doc, 1,348-char RoomDreamer summary |

### Capabilities Demonstrated

- **Topic-isolated room spawning**: EggBot creates a dedicated `TeslaMate Drive Notifications` room and migrates delivery away from the general ops room.
- **Smooth migration from ad-hoc script to native webhook**: Started with a temporary local listener; once native inbound webhooks landed in Summon, one user message triggered the team to migrate the server-side trigger script directly onto the formal webhook and verify delivery.
- **Persistent personal preferences & place aliases**: The user stated once their recurring place aliases (e.g., home, office, regular charger) and a quiet-room rule ("post drive summaries and outage alerts only; no routine log chatter"). On real drives days later, incoming webhooks automatically resolved coordinates to those familiar labels and posted brief natural summaries.
- **In-desk resolution of watchdog alerts**: When a `loop_stall` alert fired during migration, the lead inspected the session privately, confirmed it had already gathered the required data, and closed it silently via `details` without alarming the user.

## Measured Host Telemetry & Prompt Cache Sample

The numbers below are aggregated directly from `usage.sqlite` on that always-on Windows host between 2026-11-27 and 2026-12-02 11:30 (UTC+8) (4,342 total calls; 4,118 succeeded calls with complete provider cache telemetry, spanning multiple `0.7.x` builds—public `main` first bumped to `0.8.0` at 14:46 UTC+8 on 2026-12-02):

| Metric | Measured Value | Notes |
| --- | ---: | --- |
| Overall weighted input cache hit rate | **92.19%** | Aggregated only across calls with consistent provider cache fields: `cacheHitTokens / (cacheHitTokens + cacheMissTokens)` |
| Room main chat cache hit rate | **92.71%** | Observed under that host's configured chat model mix (stable room public prefix plus explicit cache breakpoints on supported OpenAI Responses models; not broken down per model) |
| Pi work session cache hit rate | **91.68%** | Observed prefix reuse across multi-step in-process tool loops |
| Fast-read cache hit rate | **51.79%** | Short batched routing judgments |
| Fast-read call latency (516 succeeded calls) | Median **1.16 s** / P95 **11.43 s** | Measures fast-read model calls only, not end-to-end chat latency; provider-dependent and not sub-millisecond |

> Note: These figures are self-reported measurements from one production host under a specific model mix and workload—raw logs and SQLite ledgers are intentionally omitted from the public repository and cannot be independently recomputed from this tree. They are not guaranteed constants across all setups, and because no controlled A/B benchmark toggling fast-read on vs. off has been run on identical message streams, the documentation avoids claiming a fixed percentage for "quiet-mode token savings."

## Implementation Entrypoints

- Silent `details`-only handoff discipline & user-visibility filter: [system-prompt.mjs](../bot/src/agent/system-prompt.mjs#L27-L29) · [isInternalOnlyMessage](../capabilities/chatroom/message-data.mjs#L150)
- Immediate writes to `host-profile.md`, per-Bot private memory, and shared knowledge: [tool-files.mjs](../capabilities/platform/tool-files.mjs#L32-L162) · [folders.mjs](../capabilities/bot-management/folders.mjs#L185-L207)
- Asynchronous background consolidation (RoomDreamer): [room-dreamer.mjs](../bot/src/runtime/room-dreamer.mjs#L214)
- Interactive prompt cards & response validation: [normalizePromptResponse](../capabilities/chatroom/prompts.mjs#L139-L232)
- Usage ledger & cache hit accounting: [usage.mjs normalization](../bot/src/agent/usage.mjs#L9-L33) · [usage.mjs totals](../bot/src/agent/usage.mjs#L95-L105) · [usage.js](../web/frontend/usage.js#L46)
