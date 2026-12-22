English | [简体中文](SUPERBOT.zh-CN.md)

# SuperBot Architecture, Built-in Roles & Peer Collaboration

**The group works out what to build. One continuous engineering thread builds it. Peers can challenge the direction throughout.**

A user can start with a rough feeling—Summon draws on project history, domain judgment, independent ideas, and bounded prototypes to shape it into a proposal worth building. Or a user can hand off a clear, scoped request straight to the right specialist. Earlier versions split daily chat, team staffing (a standalone EggBot), and deep discussion across separate actors or competing tracks. The current architecture unifies coordination and team management inside **Summon (SuperBot, `group-lead`)**—the same teammate talking with you—while giving every specialist independent judgment, self-owned watches, and direct objection rights.

## 1. Four Core Architectural Decisions

| Decision | What users experience |
| --- | --- |
| **Summon assumes the SuperBot role; standalone EggBot retires** | The same Summon discussing a proposal with you also organizes the discussion and manages the team. New rooms no longer inject a second coordinator, and no background actor makes private commitments behind your back. |
| **One core main conversation per member per room + parallel resumable work conversations** | Conversation, intent interpretation, proposals, and direction calls live in one core main conversation per member per room. Team management (`team_management`), progress tracking (`progress`), and deep research (`research`) run in parallel resumable internal work conversations without blocking each other. |
| **Independent Bot judgment with multi-target Fast Read** | Lead-first waiting is removed. Specialists can answer directly, investigate independently, and challenge Summon. Code consolidates routine progress and heartbeats first, waking models only on changes that actually call for judgment. |
| **One continuous ADE thread per coupled engineering effort** | Consequential AI-introduced choices surface in the room for peer scrutiny or small prototypes before broad implementation begins. Requirement changes and corrections flow back to the same work-engine (ADE) session with explicit version deltas while leaving implementation mechanics to the executor. |

> Here **ADE** refers to an external work engine (such as Codex, Claude Code, Antigravity, Grok Build, or OpenCode) capable of maintaining continuity across a project. “10% → 100%” describes the distance between an initial user expression and an actionable understanding—there is no artificial completeness score or mandatory number of discussion rounds.

---

## 2. Built-in Roles, Full Specialist Management & EggBot Retirement

### 2.1 Who joins a room

| Built-in role | Held by | Responsibility & authority |
| --- | --- | --- |
| `group-lead` | **Summon (SuperBot)**, the standing lead | Communicates directly with the user, separates inquiry (`inquiry`) from execution authority (`execute`), and coordinates goals and delivery. Runs parallel `team_management` work conversations to search the directory, reuse existing specialists or create long-term roles, maintain all non-system specialists' instructions, `public_duty`, `skills/`, and `scripts/`, manage global host experience/profile, and run local work-engine maintenance in the system room. |
| `default` | Long-lived domain specialists | Own a concrete domain over time, keeping durable craft in `public_duty` and instructions, accumulating personal skills and experience, and delivering assigned work. Retain independent watch registration (`register_watch`) and direct objection rights (`object_decision`) without needing the proposer's permission. |
| `eggbot` (retired, legacy preserved) | Pre-existing EggBot records on upgraded hosts | Fresh installs and new rooms no longer create or auto-inject a standalone EggBot. Upgraded hosts preserve historical EggBot message attribution and archives, while team reflections and idea cards route to Summon. |

Rooms can reuse the same specialist or create dedicated ones. Per-room conversation contexts remain isolated so unrelated threads never bleed together, while each member retains one coherent identity, skill set, and cross-room visibility over its own sessions. [Role definitions](../capabilities/bot-management/roles.mjs) · [Bot service](../capabilities/bot-management/service.mjs) · [Room lifecycle](../capabilities/chatroom/room-lifecycle.mjs)

### 2.2 One staffing request, three expected outcomes

When a user asks to “settle on a video-production workflow we can reuse,” Summon's `team_management` follows three deterministic branches depending on existing coverage:

| Branch | Existing coverage | Observable outcome |
| --- | --- | --- |
| G01-A | No video specialist inside or outside the room | Summon checks the team directory, creates one suitable long-term specialist role, adds them to the room, and hands off a concrete first task. |
| G01-B | A matching specialist already exists outside the room | Summon invites that specialist under the same member ID (isolating foreign-project paths automatically) and hands off the work instead of creating a duplicate. |
| G01-D | The video specialist in the room has explicitly taken ownership | No duplicate role or invitation; membership stays unchanged while peers remain free to raise independent design objections if needed. |

### 2.3 Four-layer isolation for clean cross-project specialist reuse

Earlier reused specialists could accidentally carry repository paths or product rules from a previous project into a new room. The runtime now separates member context into four strict layers:

1. **Durable craft & long-term identity**: Role capability, methodology, and explicit user-stated long-term boundaries stay with the member.
2. **Personal experience & skills**: Reusable workflows stored in `skills/`, `scripts/`, and `.local/memory/`. Summon can revise non-system specialists' instructions and skill files when prompted by real lessons, cross-project drift, role mismatch, or user requests.
3. **Project-bound rules and paths**: Repository paths, attached workspaces, Room Project Playbooks (`memory/rooms/<shortKey>.md`), and `knowledge/projects/<slug>/` stay bound to their project/room and are delivered as **directory + concise summary + full readable file handle** on demand (natural-language regex stripping of specialist instruction lines is removed).
4. **Scoped temporary focus & independent watches**: Summon can assign versioned per-room temporary focus via `manage_field(action: "set_temporary_focus")`, delivered incrementally via `state_diff` and cleared explicitly when the matter concludes—without touching other rooms where the specialist works or busting static prefix caches. Specialist-owned watches (`register_watch`) and direct objection paths (`object_decision`) are platform-protected and cannot be erased or suppressed by a convenor. [Identity assembly](../bot/src/agent/system-prompt.mjs) · [Focus, watch & objection actions](../capabilities/platform/field-actions.mjs#L61) · [Focus and watches](../capabilities/platform/field-focus.mjs) · [Objections](../capabilities/platform/field-decisions.mjs#L93)

---

## 3. How One Summon Handles Concurrent Work

```mermaid
flowchart TB
    R["Room · original requests · peer objections · artifacts"] <--> C["Summon core main conversation"]
    R <--> P["Independent specialists & their Fast Read"]
    R --> F["Summon Fast Read"]
    E["Schedules, monitoring & work events"] --> D["Consolidate & record in code"]
    D -->|Routine receipts & heartbeats| T["Tasks, progress & waiters"]
    D -->|Changes needing judgment| F
    D -->|Key changes delivered independently to relevant specialists| P
    F -->|Wake or notify| C
    F -->|Parallel dispatch by duty| W["team_management · progress · research"]
    T <-->|Read or update as needed| W
    C <-->|Goals, results & open questions| W
    C -->|Summon may own the work| A["Responsible member & continuous ADE session"]
    P -->|A specialist may own the work| A
    A -->|Progress, choices, artifacts & blockers| D
    C <-->|Read or update as needed| T
```

Creative discussion, routine monitoring, and active engineering can coexist in the same room. You can ask “how far along is the build?” or “bring in the character artist” while continuing a design discussion—status lookups and staffing never wait behind deep research.

| Internal context | Reads | May decide | When it returns to the core conversation |
| --- | --- | --- | --- |
| **Fast Read** | New events, current watches/focus, active conversations, outstanding waits | Target list, actions (`record` / `wake` / `hint` / `interrupt`), optional effort escalation | A new goal needs interpretation, a peer objects, or direction must be revisited |
| **Core main conversation** | User's original words, relevant history, peer views, current commitments, key artifacts, open questions | Talk to the user, organize independent exploration, propose direction/assignments, choose the next authorized action | This is the single public Summon identity in the room |
| **Team management (`team_management`)** | Role directory, personal instructions, temporary focus, model capabilities, quotas | Execute agreed lookups, invites, role creation, prompt and skill updates | Changes affecting standing duties, resource boundaries, or discussion direction |
| **Tasks & progress (`progress`)** | Goals, macro stages, sessions, receipts, failures, delivery versions | Merge progress, maintain the panel, answer verifiable status queries directly, spot omissions | Goal changes, consequential decisions, first assessable artifacts, persistent stalls, or disputes |
| **Research & execution (`research` / ADE)** | Specific question, original files, dual workspaces, tools, existing session | Investigate or build within scope; return findings, evidence, and uncertainty | A premise breaks, scope must expand, or an assessable artifact arrives |

### Single-source Room State Summary & need-driven read-only research

- **Recoverable Room State Summary (`room_state_summary`)**: Built deterministically on each context assembly from authoritative records—members, workspaces, goals, live sessions, proposals/objections, open questions, delivery versions, temporary focus, and update-blocked dispatches—eliminating long peer-to-peer status recaps. [Room state summary](../capabilities/platform/room-state-summary.mjs) · [Unified dispatch](../bot/src/runtime/dispatch.mjs)
- **Dynamic escalation & channel isolation inside the unified core conversation**: Harder judgment calls escalate chat reasoning depth (`elevated_deep` / `requested_effort`) right inside the member's core conversation instead of splitting into a rival public deep-chat track, and the old per-room single-bot deep lock is gone. Dedicated `team_management` and `progress` work conversations stay on standard effort, enforce per-`work_kind` `manage_field` sub-action allowlists (keeping proposals and user-decision governance in `main`), and receive sibling-channel awareness during parallel fan-out so parallel slices never duplicate each other.
- **Empowered investigation & need-driven read-only research helper (parallel, non-blocking)**: Main conversations, internal work conversations (`research`, `progress`, `team_management`), and all auxiliary models (`fast_read`, `task_observer`, `pulse_glance`, `reflection`, `room_dreamer`, gate semantic verification) receive full read-only investigation tools through the managed `aux_investigation` channel (`aux-tool-loop.mjs`): `read`, `find`, `web_search`, real-workspace `exec` (no forced `research-scratch` cwd isolation), and read-only `open_session(access:"read")`. Research sessions bind the active goal revision, stay isolated from `TaskObserver` formal engineering progress, run in parallel without blocking `main`, and always return evidence (including lossless `findings_file` handles for oversized outputs) privately via `research.findings` rather than broadcasting publicly or spawning competing engineering threads. [Shared aux tool loop](../bot/src/runtime/aux-tool-loop.mjs) · [Deep resolver](../capabilities/models/deep-resolver.mjs) · [Per-member deep state](../bot/src/runtime/deep-track-state.mjs) · [Read-only engine helper](../bot/src/runtime/deep-engine-runner.mjs)

---

## 4. Independent Fast Read, Multi-Target Routing & Peer Dissent

### 4.1 Deterministic code first, model judgment only when it can change a decision

1. **Code handles deterministic bookkeeping**: Routine commands, heartbeats, unchanged states, and automatic retries update activity timestamps and counters directly without invoking Fast Read or an observer model. Explicit stops reach affected executors first; direct `@`-mentions and explicit replies route straight to the addressed member. [Code-first task observer](../bot/src/runtime/task-observer.mjs) · [Execution receipts](../capabilities/platform/execution-receipts.mjs)
2. **Multi-target routing replaces binary `quiet / main`**: Fast Read asks **“Which decision could change if this member thought once more?”** and emits a list of destinations and actions (an empty list means listen quietly):
   - `record`: deterministic fact or progress update (skips model wakeup when ownership is unambiguous);
   - `wake`: start or resume the responsible core or work conversation;
   - `hint`: inject new source text or evidence into work already in progress without disrupting it;
   - `interrupt`: request pause and reread, executed by the platform according to permissions and real engine capabilities.

| Room event | Direct destination | When the core conversation wakes |
| --- | --- | --- |
| “Invite our existing character artist into this room.” | `team_management` looks up and invites them within permissions | Multiple candidates affect project direction, or a new standing role is required |
| “How far along is the build?” | `progress` reads live build state and answers concisely | Actual output contradicts an earlier commitment and the plan must change |
| “Stop the current approach—let players engage freely.” | Platform prioritizes stop, progress records impact, existing ADE session gets the correction | Core conversation wakes concurrently to settle what still applies and what may resume |
| “Level one runs, but I spend the whole time staring at the floor.” | Core conversation and relevant specialists receive artifact feedback independently | Immediately revisit gameplay direction instead of merely updating progress |

### 4.2 Catching proposals that look sound but deserve scrutiny

- Lead-first waiting is gone, along with old prompt rules telling Bots to stay silent whenever someone else already owns the task. Specialists register explicit watches (`register_watch`) describing what change they are waiting for and what question they will evaluate when it arrives.
- Even when Summon presents a coherent plan, any specialist can think independently, post concerns and alternatives directly to the room, and bind an objection (`object_decision`) to the live goal without the proposer's approval.
- Discussions stop naturally: agreements, known progress, and repeated logs never trigger all-member review loops. Without new evidence, conversations wait for the next real artifact, scheduled check, or user input. [Fast-read routing](../bot/src/runtime/fast-read.mjs) · [Multi-target decisions](../bot/src/runtime/fast-read-decision.mjs) · [Delivery guards](../capabilities/platform/delivery-guards.mjs)

---

## 5. Execution Entry Boundary & Continuous Engineering Thread

Fast Read cannot block a single main-conversation turn from proposing an idea and immediately launching full-scale implementation in the next tool call. The platform therefore enforces one shared **execution entry boundary** across `open_session`, `send_input`, and direct writes into attached code workspaces. [Dispatch contract](../capabilities/platform/contract-work.mjs) · [Session preparation & boundary check](../capabilities/platform/session-preparation.mjs) · [Proposals & objections](../capabilities/platform/cognition-decisions.mjs)

### 5.1 Separating discussion, proposals, and scoped execution

| State at execution entry | Runtime action |
| --- | --- |
| User asked only to discuss (`inquiry`) or authorized a narrower scope | Enforce the authorized scope strictly; internal plans, Bot paraphrases, or peer agreement cannot widen authority. |
| Authorized, unambiguous work with no active dispute | Dispatch directly to the owner without inventing ceremonial review tasks. |
| Operation depends on an unresolved AI-introduced broad `proposal` | Record the proposal and surface it in the room. Explicit user boundaries (`discuss_only`, unexpanded `partial_sample`, user `rejected` vetoes, unresolved user objections, and locked stage gates) remain hard-enforced. When the user has already authorized `full_execute`, AI-internal `pending_review`, same-turn proposals, or bot-only objections surface as **soft notices (`proposal_notices`)** so the AI can decide whether to gather peer/sample input or proceed. Read-only research (`access: "read"`) and bounded samples (`sample_scope: true`) proceed freely in parallel. |
| Peer counterexample, prototype evidence, or user decision arrives | Explicitly keep, adjust, or revoke the affected choice against the original goal, then continue under the updated scope; when a user decision approves `authorization_scope: "partial_sample"` via `decision_feedback`, bounded samples (`sample_scope: true`) proceed immediately while un-scoped broad engineering remains guarded until `full_execute` approval arrives. |

### 5.2 Three-layer handoff and live course correction in one ADE session

- **Three-layer handoff**: Every launch or resume packs ① original user intent (verbatim messages, attachments, and later corrections), ② the direction and experience the group agreed to verify, and ③ current scope, freedom of implementation, and `first_feedback_point`—leaving internal engineering mechanics to the work engine.
- **In-band revision sync**: The platform tracks each session's last delivered `goal_revision` and room `stop_epoch`. When redirecting via `send_input` or resuming a native session, the runtime explicitly delivers requirement deltas, original user references, active constraints, and revoked choices. Explicit stops interrupt promptly and report real engine state. [Input delta sync](../capabilities/platform/execution-input.mjs) · [Resumed engine launch](../capabilities/services/exec-launch.mjs)
- **Delivery separated from user adoption**: Step completion, delivered artifact versions, and explicit user adoption are tracked separately, and `TaskObserver` can no longer unilaterally close a user goal. Rejecting a delivered version attaches the user's feedback and rejection reason to that version and reopens affected choices so future runs recall what failed and why. [Task updates & reopening](../capabilities/platform/task-update.mjs) · [Delivery results](../capabilities/platform/cognition-results.mjs) · [Work case archive](../capabilities/platform/cognition-work-cases.mjs)

---

## 6. Runtime Reliability & Memory Foundation

The SuperBot architecture rests on concrete runtime reliability mechanisms built to eliminate “apparent amnesia” and silent state loss:

- **Wire-accurate estimation & action-preserving context pruning**: Token estimation follows actual provider request structure, and context trimming preserves the current user request, latest corrections/stops, unfinished operations, and complete recent assistant tool-call/result groups as atomic units (saving minimal continuation state when even the latest group overflows, never looping blindly on blank context). [Estimation & projection](../bot/src/context/projection.mjs) · [Action-preserving room history](../bot/src/context/transcript-pruning.mjs#L218)
- **Read-time image facts vs live reload status**: Separately records what version was read at the time versus whether the file can be reloaded now—so overwritten, oversized, or removed files never masquerade as past read failures. [Read-time image facts](../bot/src/agent/model-images.mjs)
- **Periodic reflection checkpoints & duplicate send/launch guards**: Consecutive main-turn `exec` calls, multi-step `pi` turns, and same-version repeat `read` calls replace hard cutoffs with blunt reflection checkpoints (allowing continuation when the AI judges it necessary); `read` cache keys include `lines` and only reuse cached output when both stored and live versions are trustworthy and settled; message deduplication uses exact text + target debouncing (fuzzy similarity suppression removed) and cancel transactions commit synchronously so stale receipts cannot resurrect stopped tasks. [Tool invocation & checkpoints](../bot/src/agent/tool-invocation.mjs) · [Synchronous cancel transaction](../capabilities/platform/tool-execution.mjs) · [Startup recovery](../capabilities/platform/platform-startup.mjs)
- **Zero language dependence & lossless original-intent preservation**: All natural-language wordlists, regexes, and length thresholds for routing, gating, nudges, or urgency are removed; origin resolution relies purely on structured identity, references, and reply links. User messages, decisions, objections, and engine/tool outputs are never silently truncated—oversized payloads spill losslessly to `capabilities/tool-spills/` with exact paths, char counts, and line counts. [Origin resolution](../capabilities/platform/cognition-origin.mjs)
- **Full local history access & end-to-end reasoning audit**: Local AI history scanning removes bounded 2M+6M head/tail slicing and keyword sampling, exposing complete session files and bidirectional user/assistant turns, while `usage.sqlite` audits `requested_effort`, `policy_effort`, `sent_effort`, `reasoning_status`, `turn_kind`, and `prune_stage` on every call. [Local history scanner](../capabilities/platform/local-history-scanner.mjs) · [Turn extraction](../capabilities/platform/history-turns.mjs#L33) · [Usage & effort audit](../bot/src/agent/usage.mjs)

---

## Further Reading

- [System Architecture](ARCHITECTURE.md) (dual-workspace model, three-scope memory, and state ownership)
- [Model Routing & Execution Connections](MODEL_CONNECTIONS.md) (purpose routing, deep resolver, and equal work engines)
- [Proactive Assistance & Attention Architecture](PROACTIVE_ASSISTANCE.md) (L1–L5 initiative, mandates, and attention scheduling)
- [Security & Credentials Architecture](SECURITY_ARCHITECTURE.md) (`vault.enc`, HTTP Secret Broker, and unified redaction kernel)
- [Real-World Production Cases & Telemetry](REAL_WORLD_CASES.md)
