English | [简体中文](ATTENTION_SURFACE.zh-CN.md)

# Attention Surface, Transitional Focus & Unified Room Lifecycle

**Design baseline · 2026-12-21 · Initial source baseline v0.9.8 (Frontend approved: Option 1 · Subtle Indented Dropdown Under Summon Main Card)**

> **Current status**: This document defines the top-level product and minimal-UI evolution that extends Summon Bot's existing [Proactive Assistance & Attention Architecture](PROACTIVE_ASSISTANCE.md) (`AttentionField`) from a background scheduler into a calm **Attention Surface**—solving main-room overload, unhomed quick tasks, and the dual "conversation / room graveyard" problem without breaking Cybercab's clean minimalism. **Phases 1–4 (backend Attention Surface foundation, `detach_to_focus` handoff, promotion suggestions & quiet-background policy, and Option 1 UI across Web, Tauri Desktop/Lite, native iOS, and native Android) are fully implemented**. All parts strictly honor the repository-wide "Empower, Never Shackle" and zero-language-heuristics rules ([Development Conventions](../AGENTS.en.md)).

---

## 1. First Principles & Diagnosis

Summon Bot's **static multi-Bot room** solves the core failure mode of conversation-centric ADEs (ChatGPT, Codex, Claude Code): juggling dozens of disconnected threads by hand during large projects with no durable team memory. However, when daily usage mixes **casual searches, quick one-off jobs, cross-room notifications, and long-term projects**, three root mismatches emerge:

| Observed Friction | Root Cause | Current Code Entrypoints |
| --- | --- | --- |
| **Overloaded main room (`Summon`)** | The main room mixes an **inbound event stream** (cross-room relays, pending confirmations, reminders) with **outbound user work** (ad-hoc search, multi-turn exploration, quick tasks); its `room_presentation: "companion"` also hides the work progress band. | [Role duties](../capabilities/bot-management/roles.mjs#L10) · [Hub feed](../web/frontend/app/hub-feed.js) · [Work band](../web/frontend/app/work-band.js#L9-L62) |
| **No lightweight middle ground** | Only two extremes exist ("main room" vs. "create a permanent group"), so quick jobs feel too heavy for a new group yet clutter the main room. | [Room lifecycle](../capabilities/chatroom/room-lifecycle.mjs#L189-L250) |
| **Dual-graveyard trap** | Copying conversation-centric ADEs by adding "+ New Chat" / "Recent Conversations" brings back the **conversation graveyard**; leaving temporary mini-project rooms to manual archiving creates a **room graveyard**. | [Sidebar sections](../web/frontend/app/sidebar.js#L130-L195) · [Hard archive block](../capabilities/chatroom/service.mjs#L328) |

### Five Non-Negotiable Design Axioms

1. **The Room remains the single top-level abstraction for large multi-session work**: Never invent a redundant "cross-room mega-task" board above rooms.
2. **Never force the user back into managing a "conversation list"**: No "+ New Conversation" button and no ever-growing sidebar history of ad-hoc chat threads.
3. **Preserve Cybercab minimalism strictly**: **Active lightweight tasks live inside a subtle indented dropdown beneath the `Summon` main card (Option 1)**; the existing group list stays essentially untouched; **the chat window adds zero extra panels, bars, or buttons**—never sliding back into an airplane-cockpit dashboard.
4. **One `AttentionField` governs every promotion, keep-alive, and demotion**: High-tension items stay visible, cooled items glide quietly out of sight, and recurring work condenses naturally into permanent rooms.
5. **Separate "Warm Shelving (attention demotion)" from "Hard Archiving (runtime suspension)"**: Automatically tucking cooled rooms into the Room Shelf must never freeze messaging or kill active webhooks/wakeups. All mechanics remain 100% free of natural-language keyword lists, turn-count cutoffs, or character thresholds.

---

## 2. Four-State Lifecycle & Tension Phase Transitions

Every conversation and room lives on one continuous lifecycle. Users simply speak in the main room without ever pre-selecting a mode ("Search" vs. "Task" vs. "Project"):

```mermaid
flowchart TD
    Hub["0. Main Entry · Summon<br/>One-shot Q&A / Cross-room feed / Reminders"]
    Focus["1. Main-Room Dropdown Focus · Transitional<br/>Under Summon card · ≤ 5 items · Short half-life"]
    Project["2. Project Room · Permanent Top-Level<br/>Multi-session heavy work · Long half-life"]
    Shelf["3. Room Shelf · Warm Shelved<br/>Out of main sidebar · Live webhooks · Send to resurface"]
    Archive["Hard Archived · Suspended<br/>Explicit user pause · Auto-wake & webhooks off"]

    Hub -->|"Semantic deepening / background quick job<br/>Smooth detach (carries context, quiet Hub signpost)"| Focus
    Focus -->|"Multi-day recurrence / attached repo / staffing / user action<br/>In-place promotion (zero migration)"| Project
    Focus -->|"Unlocked & energy decays / evicted past 5 / user clicks Done"| Shelf
    Project -->|"Unpinned, unlocked & long-window tension fully cools"| Shelf
    Shelf -->|"Searched & messaged / recharged by new external evidence"| Focus
    Shelf -->|"Project room woken by new message or external event"| Project
    Project -.->|"Explicit user suspension"| Archive
    Shelf -.->|"Explicit user suspension"| Archive
```

### Stage Responsibilities & Transition Boundaries

| Lifecycle Stage | Underlying Field | UI Surface & Behavior | Promotion / Demotion Rules |
| --- | --- | --- | --- |
| **0. Main Entry (Hub)** | `room_lifecycle: "hub"` | Existing top `Summon` paper-cut hero card; handles one-shot queries, reminders, preferences, and cross-room notifications. | One-shot answers end cleanly with zero residue; once a topic deepens or launches a quick job, Summon semantically detaches it to **1**. |
| **1. Main-Room Dropdown Focus (Transitional)** | `room_lifecycle: "focus"` | **Subtle indented dropdown directly beneath the `Summon` card (≤ 5 items; completely hidden when empty)**; isolated from main-room noise, uses the existing single-line work band, suppresses unsolicited `team_management` staffing. | **Demote → 3 (Warm Shelf)**: When unlocked, decays over a short half-life (default 24h), evicts the lowest-energy idle item past 5, or exits immediately via "Accept & Shelve".<br>**Promote → 2 (In-place)**: Multi-day recurrence, external repo attachment, specialist staffing, or user action flips `room_lifecycle: "project"` in place. |
| **2. Project Room (Top-Level)** | `room_lifecycle: "project"` | **Keeps the existing pinned tiles and single-line group list essentially unchanged**—no extra multi-line sub-trees or status panels. | **Pinned (`shelf_policy: "pinned"`)**: Permanently anchored, immune to auto-shelving.<br>**Unpinned**: When unlocked and fully cooled over a long half-life (default 7–14 days), quietly glides into **3**—eliminating the room graveyard. |
| **3. Room Shelf (Warm Shelved)** | `shelved_at != null` | Quietly upgrades the existing bottom **Archive Assistant** row into **Room Shelf** (sorted by recent activity, instantly searchable). | **Warm hibernation, never frozen**: Opening and sending a message immediately resurfaces the room; enabled webhooks and wakeups keep running. |
| **4. Hard Archived (Suspended)** | `archived_at != null` | Marked "Paused" inside the Room Shelf; preserves history and files. | Only entered or exited by explicit user action; pauses automatic Bot wakeups, schedules, and webhooks. |

---

## 3. Reusing `AttentionField` Physics & Keep-Alive Locks

Rather than building a parallel "recency engine", this design plugs room lifecycle directly into the existing [AttentionField](../capabilities/platform/attention-field.mjs) and [AttentionScheduler](../capabilities/platform/attention-scheduler.mjs) (see [Proactive Assistance & Attention Architecture](PROACTIVE_ASSISTANCE.md#lifecycle)):

### 3.1 Exponential Decay & Independent Evidence Recharge

- **Same decay formula**: Reuses [`effectiveEnergy(tension, nowMs)`](../capabilities/platform/attention-values.mjs#L133-L143) computed strictly from `last_evidence_at` and `decay_half_life_hours`:

$$
E(t) = E_0 \cdot 2^{-(t - t_{\text{evidence}})/H}
$$

- **Role-appropriate half-lives (inertia)**:
  - `focus` transitional items: short half-life (default $H = 24\text{ h}$), shelf threshold $E_{\min} = 0.25$ (~48 hours of zero new evidence to auto-shelve; or immediate eviction of the lowest-energy unlocked item if active Focus count exceeds 5).
  - Unpinned `project` rooms: long half-life (default $H = 168\text{ h}$, 7 days), shelf threshold $E_{\min} = 0.25$ (~14 days of complete inactivity with zero open commitments before quietly shelving).
- **Anti-phantom keep-alive**: Strictly reuses [`EVIDENCE_KINDS`](../capabilities/platform/attention-values.mjs#L37-L44) and [`mergeEvidenceRefs`](../capabilities/platform/attention-values.mjs#L94-L108)—only genuine `user_message`, `user_action`, `external_event`, `tool_result`, or `engine_receipt` entries refresh `last_evidence_at` and boost energy. Bot paraphrases, heartbeats, and background sweeps never fake activity.
- **Temporal Horizon Resurgence (forward gravity via `resurface_at`)**: When a thread is anchored to an upcoming time window (e.g., discussing a weekend outing on Monday, an upcoming flight/meeting, or a month-end deadline), Summon may attach `resurface_at` / `resurface_reason` via `detach_to_focus` or `manage_field(action:"set_room_horizon")`. The room still cools and shelves normally during interim days (zero weekday clutter). When the window arrives (outside quiet hours, not stale past 48h, and user isn't already active), the 0-token sweep fires `horizon_resurface` into that room's Summon main conversation: Summon checks whether the plan is still timely (staying silent if cancelled/stale so the room never pops up mysteriously), optionally verifies live variables (weather, bloom/opening status, logistics), and sends one concise, natural check-in message—which organically resurfaces the room with a real unread preview and unread lock. Manually shelving ("Accept & Shelve") or setting `resurface_at: null` permanently disarms the anchor.

### 3.2 Four Deterministic Keep-Alive Locks (Zero-Token Safety Floor)

Any `focus` or `project` room matching at least one condition below is **strictly exempt from auto-shelving**:

1. **Explicit anchor lock**: Built-in rooms (`Summon`, `System Maintenance`) or rooms with `shelf_policy === "pinned"` (user-pinned core projects).
2. **Active commitment lock (`action`)**: Any live background session (`opening`, `running`, `submitted`, `waiting`, `queued`, `needs_input`, `awaiting_input`) or active in-progress goal.
3. **Pending interaction lock (`interaction`)**: Any unanswered structured `prompt`, unresolved `awaiting_reply`, or locked stage gate (`gate.locked === true`).
4. **Unread delivery / message lock**: Any unread reply or newly delivered artifact that the user has not yet viewed.

### 3.3 Runtime Split: Warm Shelving vs. Hard Archiving

Currently, [`ChatroomService.send`](../capabilities/chatroom/service.mjs#L328), [`RoomLifecycle`](../capabilities/chatroom/room-lifecycle.mjs#L267), and [`RoomNotifications`](../capabilities/platform/room-notifications.mjs#L35) treat `archivedAt` as a hard stop. Splitting attention visibility from runtime suspension fixes both:

| Runtime Behavior | Warm Shelved (`shelved_at != null`) | Hard Archived (`archived_at != null`) |
| --- | --- | --- |
| Occupies main sidebar | No (tucked into bottom **Room Shelf**) | No (under **Room Shelf · Paused**) |
| Send a message directly | **Allowed** (sending clears `shelved_at`, recharges energy, and resurfaces immediately) | Blocked until explicitly restored |
| Inbound webhooks & wakeups | **Continue normally**; key summaries surface via `surface_to_summon` | Paused |
| Quiet background receivers | Supports `shelf_policy: "quiet_background"` (e.g., TeslaMate drive feed): ingests events and surfaces summaries to Hub **without repeatedly popping the room back into the main sidebar** | Disabled |
| Memory, workspaces & search | 100% intact and instantly searchable | Read-only history retained |

### 3.4 Zero-Language-Heuristics Split (Code vs. AI)

- **Deterministic code layer (0-token, structural facts only)**: Computes `effectiveEnergy`, enforces the four keep-alive locks, executes ≤ 5 slot convergence and cooled-room shelving, and tracks structural promotion signals (e.g., distinct active calendar days).
- **AI layer (pure semantic judgment)**:
  1. **When to detach (`Hub → Focus`)**: Main-room Summon judges semantically—keeping only true one-shot lookups in the Hub, while proactively detaching any thread once the user starts following up back-and-forth on the same topic (casual life planning like weekend outings/travel/shopping as well as deeper work or multi-step jobs)—no hardcoded "after N turns" or character-count cutoffs;
  2. **When to suggest or execute promotion (`Focus → Project`)**: For purely exploratory or multi-day casual topics, Summon mentions promotion naturally rather than cluttering the formal group list; when the user explicitly asks to turn the current Focus into a formal group, **or when the topic transitions under explicit user execution authorization into a substantive multi-stage project build / multi-stream engineering effort (e.g., creating/attaching an external project workspace, launching a formal `execute` project task, or needing specialist teammates)**, the Focus room lead directly invokes `promote_focus` to upgrade the room **in-place** (optionally renaming, adding specialists, or attaching workspaces in one step) with zero duplicate rooms or leftover Focus entries. When the user promotes a Focus room manually via the UI and no specialist bots are present yet, the platform triggers a lightweight `room_promoted` wake so the room lead assesses team staffing without disrupting active sessions; formal Project rooms continuously expose the complete, untruncated `available_team_bots` directory at every stage.

---

## 4. Smooth Hub-to-Focus Detach & Gentle Focus Follow

### 4.1 Detach Tool: `detach_to_focus`

Add a lightweight tool `detach_to_focus` in [`contract-rooms.mjs`](../capabilities/platform/contract-rooms.mjs), available exclusively to the Summon lead inside the `Summon` main room:

- **Arguments**:
  - `title` (required): Concise topic title (e.g., `"NAS Comparison"`, `"Invoice Excel Cleanup"`).
  - `carry_message_ids` (required array): Exact message IDs / `#seq` in the main room belonging to this topic (selected semantically by Summon—**never sweeping in interleaved unrelated notifications or separate queries**).
  - `opening_note` (optional): Concise goal and constraints handoff if work continues immediately in the new Focus.
  - `initial_half_life_hours` (optional): Defaults to `24`;
  - `resurface_at` / `resurface_reason` (optional): Future ISO-8601 timestamp with timezone and brief reason for natural horizon resurfacing when the time window arrives.
- **Atomic server transaction**:
  1. Creates a lightweight room with `mode: "group"`, `room_lifecycle: "focus"`, `room_presentation: "work"`, `initiative_policy: "important_only"`, `origin_room: { kind: "room", id: "room-default-summon" }`, `skip_welcome: true`, and members `["user", summon.id]`.
  2. Carries the specified `carry_message_ids` (preserving attachments, references, timestamps, and `detached_from_message_id` provenance) into the new Focus as continuous opening history.
  3. Replaces those messages in the main room view with a whisper-quiet centered signpost: `card: { kind: "focus_handoff", status: "open", title, target_room_id, folded_message_ids }` (rendered as a single light pill `Expanded「<title>」›`); main-room timeline rendering hides folded bubbles so the Hub stays clean immediately.
  4. Seeds the Focus room's lifecycle tension in `AttentionField` (`domain: "room.work"`, `energy: 0.85`, `decay_half_life_hours: 24`, backed by the original user message evidence).
  5. Continues the current turn's reply or background job directly inside the new Focus (**never running duplicate sessions in both the Hub and the Focus**).
  6. Broadcasts a structured SSE event `focus_detached: { source_room_id, target_room_id, title, trigger_message_id, trigger_created_at, folded_message_ids }` (emitted ahead of the Hub signpost message refresh so the client can prefetch and transition without a blank Hub flash).

### 4.2 Gentle Client Auto-Follow (Never Jarring, Zero Extra Banners)

Upon receiving `focus_detached` (with a deduplicated per-`target_room_id` fallback if a live Hub message sync first observes the newly folded signpost), a client prefetches the new Focus timeline and smoothly transitions the viewport (while ensuring the Hub dropdown is open) **when all three conditions hold**:

1. The active chat view is currently on the `Summon` main room (not on a mobile conversation list; desktop OS window focus is **not** required at the exact instant the model finishes thinking, so briefly switching apps during a 10–30s reply still lands seamlessly in the detached Focus);
2. The Hub composer has no draft text, attachments, references, replies, cross-room replies, in-flight sends, or active IME composition;
3. The user has not sent any newer unfolded Hub message after `trigger_message_id` / `trigger_created_at` (older interleaved Q&A messages do not block auto-follow).

- **Quiet transition**: Adds no extra banner or toolbar inside the chat canvas—only leaves the centered signpost in the main room and highlights the new indented row under the `Summon` card. When auto-follow conditions are not met, never hijacks focus; gently surfaces the row inside the dropdown.

---

## 5. Frontend Display Specification (Approved: Option 1 · Minimal Cybercab Hub Dropdown)

Following interactive mockup review, **Option 1** is selected: **lightweight Focus tasks belong to a subtle indented dropdown beneath the `Summon` main card; the existing group list remains essentially untouched; the chat window adds zero new chrome.**

### 5.1 Sidebar Layout & Option 1 Visual Spec

```text
┌──────────────────────────┐
│  Summon                  │
│  ┌────────────────────┐  │  ← Existing Summon paper-cut hero card (unchanged)
│  │ 🟢 Summon      3 ▾ │  │     Only shows a subtle count + ▾ when Focus items exist;
│  │ TeslaMate · Home…  │  │     100% identical to today when empty
│  └────────────────────┘  │
│    │ ● NAS Comparison 4m │  ← Option 1: faint vertical hairline + 1–5 quiet rows
│    │ ● Dec Invoices      │     • Strictly dot + single-line title (+ live timer if running)
│    │ · AI Podcast Outline│     • Zero inline buttons, zero energy bars, zero badges
│                          │     • Right-click / hover ⋯ holds "Promote / Accept & Shelve"
│  ┌────┐ ┌────┐ ┌────┐   │
│  │Dev │ │Game│ │Home│   │  ← Existing pinned tiles (unchanged, never auto-shelved)
│  └────┘ └────┘ └────┘   │
│                          │
│  Groups ▾           ⌕ ＋ │  ← Existing single-line group list (unchanged)
│  ○ Blog CDN Move   12d   │     Auto-shelves to Room Shelf below once cooled
│  📦 Room Shelf 3         │  ← Existing Archive Assistant row upgraded to warm shelf
│                          │
│  System ▾                │
│  ○ System Maintenance    │
└──────────────────────────┘
```

**Option 1 styling & interaction rules** (reusing [hub.css](../web/frontend/cybercab/hub.css#L1-L70) and [sidebar.js](../web/frontend/app/sidebar.js#L110-L195)):

1. **Zero disruption to the Summon hero card**: Keeps `.summon-hub-card-wrap` paper-cut backing and clean Midnight border intact; when 1–5 Focus items exist, displays only a whisper-quiet toggle chip in the top-right corner of the card (breathing dot if running + count + `▾` / `▸`).
2. **Ultra-clean dropdown rows**:
   - Positioned directly below the `Summon` card with a light left indent and faint hairline (`border-left: 1.5px solid var(--line)`), making ownership under `Summon` unmistakable and never resembling a ChatGPT thread list;
   - Strictly contains a `6px status dot` + `single-line truncated title` (plus compact elapsed time only while actively running)—**no inline action buttons, energy percentages, progress bars, or secondary text lines**;
   - Ordered by active work / waiting first, then descending `effective_energy`, capped at 5 rows;
   - **"Promote to Group"** and **"Accept & Shelve"** live exclusively inside the **context menu (right-click)**, **hover `⋯` overflow menu**, and the native **detail drawer** opened via the floating title pill.
3. **Existing group list untouched**: Pinned 3-column tiles, folders, single-line room rows, and System rooms remain visually unchanged; the bottom Archive Assistant row upgrades seamlessly into **Room Shelf**, where warm-shelved rooms allow direct messaging to resurface and manually suspended rooms remain labeled "Paused".

### 5.2 Zero-Added-Chrome Rule for the Chat Window

- **Both Project rooms and Focus rooms share the exact existing Cybercab chat canvas** ([chat.js](../web/frontend/app/chat.js), [cybercab.css](../web/frontend/cybercab.css#L369-L446)):
  - Floating title pill only (zero horizontal header divider);
  - Clean message bubbles;
  - Existing floating composer shell with the single-line `composer-work-band` (clicking opens the existing `execution-drawer`)—**no top task strip, no right parallel dock, no bottom multi-card dock, and no extra banners**.
- **Focus actions stay tucked in the native detail drawer**: Clicking a Focus room's floating title pill opens the existing detail panel ([room-details.js](../web/frontend/app/room-details.js)), offering two quiet options: **"Promote to Group"** and **"Accept & Shelve"**.

---

## 6. Data Model, Protocol 3 & API Contract

Following the repository rule of zero legacy compatibility layers and clean one-shot migration ([Development Conventions](../AGENTS.en.md)):

### 6.1 Room Storage & Projected Fields

Extend [room-lifecycle.mjs](../capabilities/chatroom/room-lifecycle.mjs) and [ChatroomService.projectRoom](../capabilities/chatroom/service.mjs#L114-L138):

- `room_lifecycle`: `'hub' | 'focus' | 'project'`
  - One-shot migration on startup: `room-default-summon` → `'hub'`; all existing non-system rooms → `'project'`; `room-default-bot-maintenance` keeps `is_maintenance: true`.
- `shelved_at`: `string | null` (ISO timestamp; when non-null, tucked into the Room Shelf while remaining directly messageable and webhook-active).
- `shelf_policy`: `'auto' | 'pinned' | 'quiet_background'`
  - Defaults: `'pinned'` for built-in rooms, `'auto'` for newly created rooms;
  - Syncs client-local pinned rooms up to `shelf_policy: "pinned"` so pin and keep-alive semantics match across all four clients.
- `archived_at`: `string | null` (retained exclusively for explicit user hard suspension).
- Read-only `attention` projection: `{ energy, last_evidence_at, keep_alive_locked, promote_suggested }` (used for ordering, keep-alive protection, and detail-drawer hints—never rendered as noisy badges in sidebar rows).

### 6.2 Gateway API & Protocol 3 Events

Extend [activity-routes.mjs](../capabilities/gateway/activity-routes.mjs#L31-L88) and [room-routes.mjs](../capabilities/gateway/room-routes.mjs):

| Endpoint / Event | Purpose | Behavior |
| --- | --- | --- |
| `GET /api/state` (`buildState`) | Extended room snapshot | `rooms` returns surfaced rooms (`!archived_at && !shelved_at`, covering `hub`, `focus`, and `project`); adds `shelvedRooms` (`!archived_at && shelved_at`); keeps `archivedRooms` (`archived_at`). Includes `room_lifecycle`, `shelf_policy`, and `attention`. |
| `POST /api/rooms/:id/promote` & tool `promote_focus` | In-place Focus promotion | Validates `room_lifecycle === "focus"`, atomically sets `"project"`, clears `shelved_at`, optionally updates title/members/workspaces/shelf policy, increments `revision`, and emits `room` while preserving all messages, warm sessions, and workspaces without creating duplicate rooms. On user-triggered promotion with no specialist members yet, queues a lightweight `room_promoted` lead wake to evaluate team staffing. |
| `POST /api/rooms/:id/shelve` | Manual Accept & Shelve | Sets `shelved_at = now` (rejected for built-in or pinned rooms) and marks any Focus lifecycle tension `resolved`; never pauses webhooks or history access. |
| `POST /api/rooms/:id/unshelve` | Explicit resurface | Clears `shelved_at` and recharges lifecycle tension with `user_action` evidence. |
| `PATCH /api/rooms/:id/shelf-policy` | Update shelf policy | Switches `auto` / `pinned` / `quiet_background` (blocked on built-in rooms) and syncs across all clients. |
| `POST /api/rooms/:id/messages` (existing) | Send-to-resurface | Permits sending when `shelved_at != null && !archived_at`; unless `shelf_policy === "quiet_background"`, clears `shelved_at` and recharges tension in the same transaction (Focus returns to the Hub dropdown; Project returns to the group list). |
| SSE `focus_detached` | Smooth auto-follow | Carries `{ source_room_id, target_room_id, title, trigger_message_id, folded_message_ids }`. |

### 6.3 Zero-Token Surface Reconciliation Sweep

Hook a deterministic sweep `reconcileAttentionSurface(nowMs)` into the existing low-frequency heartbeat in [activation-nerves.mjs](../capabilities/platform/activation-nerves.mjs) / [attention-scheduler.mjs](../capabilities/platform/attention-scheduler.mjs):

1. Inspect all non-archived, non-builtin rooms: evaluate `keep_alive_locked` (live sessions, active tasks, open prompts, locked gates, unread watermarks) and current `effectiveEnergy`.
2. **Focus convergence**:
   - Auto-shelve any unlocked Focus with `effectiveEnergy < 0.25`;
   - If more than 5 Focus items remain surfaced, auto-shelve the lowest-energy unlocked items down to ≤ 5 (if all 5+ are locked by active runs or open prompts, keep-alive locks take precedence until settled).
3. **Unpinned Project convergence**:
   - Auto-shelve any `shelf_policy === "auto"` unlocked Project room whose long-half-life `effectiveEnergy < 0.25`.
4. **Promotion signal detection (0-token structural milestones)**:
   - When an active Focus has not been dismissed for promotion and matches any structural milestone—(a) external code workspace attached, (b) an active/waiting `intent === "execute"` project task, (c) `user_message` recharges across ≥ 3 distinct calendar days, or (d) membership grows past 2—set `promote_suggested: true` so Summon either promotes in-place when formal engineering is underway or surfaces a subtle hint for ongoing lightweight topics.

### 6.4 Prompt & Role Boundaries

- Update [`summonHubLeadDuty`](../capabilities/bot-management/roles.mjs#L10): keep only true one-shot lookups, reminders, and feed actions in the Hub; proactively call `detach_to_focus` with the exact topic message IDs as soon as the user begins multi-turn back-and-forth on any topic (including casual outing/planning threads) or starts a multi-step job.
- Update [`buildSystemSections`](../bot/src/agent/system-prompt.mjs#L102-L170): for `room_lifecycle === "focus"`, keep lightweight discussions and quick jobs streamlined without unsolicited team ceremony; when the user asks to upgrade or authorizes substantive multi-stage project engineering/multi-stream production, invoke `promote_focus` to upgrade the room in-place and staff specialists as needed instead of spawning a duplicate group via `create_room`. Formal Project rooms continuously expose the full `available_team_bots` catalog to Summon at any stage for dynamic staffing.

---

## 7. Four-Client Impact & Phased Rollout

Following the dual-track workflow (finalize backend + Web/Desktop first, then synchronize iOS and Android before cutting a release):

| Phase | Scope | Key Files |
| --- | --- | --- |
| **Phase 1: Backend Attention Surface Foundation** | Add `room_lifecycle` / `shelved_at` / `shelf_policy` with one-shot migration; separate warm shelving from hard archiving; implement zero-token `reconcileAttentionSurface` + keep-alive locks; emit `shelvedRooms` and `attention` in `buildState`. | [room-lifecycle.mjs](../capabilities/chatroom/room-lifecycle.mjs) · [service.mjs](../capabilities/chatroom/service.mjs) · [attention-field.mjs](../capabilities/platform/attention-field.mjs) · [attention-scheduler.mjs](../capabilities/platform/attention-scheduler.mjs) · [activation-nerves.mjs](../capabilities/platform/activation-nerves.mjs) · [activity-routes.mjs](../capabilities/gateway/activity-routes.mjs) · [room-routes.mjs](../capabilities/gateway/room-routes.mjs) |
| **Phase 2: Smooth Detach + Web/Desktop Option 1** | Add `detach_to_focus` and quiet Hub `focus_handoff` signpost; implement Option 1 sidebar (subtle indented dropdown ≤ 5 under Summon card + right-click/`⋯` menu + warm Room Shelf send-to-resurface; group list and chat window add zero extra chrome); add gentle auto-follow and detail-drawer promote/shelve actions; validate live on Desktop. | [contract-rooms.mjs](../capabilities/platform/contract-rooms.mjs) · [roles.mjs](../capabilities/bot-management/roles.mjs) · [system-prompt.mjs](../bot/src/agent/system-prompt.mjs) · [sidebar.js](../web/frontend/app/sidebar.js) · [hub.css](../web/frontend/cybercab/hub.css) · [hub-feed.js](../web/frontend/app/hub-feed.js) · [room-details.js](../web/frontend/app/room-details.js) |
| **Phase 3: Promotion Hints & Quiet Background Rooms** | Wire multi-day recurrence / workspace `promote_suggested` signals and `quiet_background` toggle for background webhook rooms. | [room-details.js](../web/frontend/app/room-details.js) · [room-routes.mjs](../capabilities/gateway/room-routes.mjs) · [attention-scheduler.mjs](../capabilities/platform/attention-scheduler.mjs) |
| **Phase 4: Native iOS & Android Parity** | Sync room lifecycle & `shelvedRooms` models, send-to-resurface, Option 1 indented Hub dropdown, detail-screen promote/shelve actions, and gentle `focus_detached` follow (keeping chat screens completely clean). | iOS: [SummonModels.swift](../ios/Summon/Models/SummonModels.swift) · [ConversationListView.swift](../ios/Summon/Views/ConversationListView.swift) · [ConversationEntriesView.swift](../ios/Summon/Views/ConversationEntriesView.swift) · [ConversationDirectory.swift](../ios/Summon/Views/ConversationDirectory.swift) · [DetailsViews.swift](../ios/Summon/Views/DetailsViews.swift)<br>Android: [RoomModels.kt](../android/app/src/main/java/org/lin0/relay/RoomModels.kt) · [HomeConversations.kt](../android/app/src/main/java/org/lin0/relay/HomeConversations.kt) · [HomeRows.kt](../android/app/src/main/java/org/lin0/relay/HomeRows.kt) · [DetailsScreens.kt](../android/app/src/main/java/org/lin0/relay/DetailsScreens.kt) · [DetailsLifecycle.kt](../android/app/src/main/java/org/lin0/relay/DetailsLifecycle.kt) |

---

## 8. Explicit Non-Goals & Guardrails

1. **No "+ New Conversation" button or infinite sidebar chat history**: Never reintroduce conversation-centric thread hoarding.
2. **No "cross-room mega-task" entity or standalone Kanban board above rooms**: Rooms remain the sole top-level abstraction for multi-session work.
3. **Never compromise Cybercab minimalism**: Do not add top task strips, right parallel docks, bottom multi-card docks, extra banners in the chat canvas, or multi-line sub-trees / inline button clutter to the room list.
4. **No natural-language keyword lists, message length limits, or hardcoded turn counts** to mechanically split or promote topics.
5. **No silent loss of active work**: Auto-shelving must never drop running jobs, unread deliverables, pending prompts, or active external webhooks.

## Further Reading

- [Proactive Assistance & Attention Architecture](PROACTIVE_ASSISTANCE.md) (`AttentionField`, tension types, authorization, and scheduling math)
- [SuperBot Architecture, Built-in Roles & Peer Collaboration](SUPERBOT.md) (unified lead, parallel work lanes, and independent peer dissent)
- [System Architecture](ARCHITECTURE.md) (dual workspaces, three-scope memory, and Empower-Never-Shackle guardrails)
