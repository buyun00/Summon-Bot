English | [简体中文](SUPERBOT.zh-CN.md)

# SuperBot Architecture, Built-in Roles & Peer Collaboration

Summon organizes the team and coordinates delivery. Specialists can take ownership and raise concerns independently. [Design decisions](DESIGN_DECISIONS.md) explains why staffing moved from EggBot to Summon while specialists retained independent judgment.

## 1. How the team divides work

| Decision | What users experience |
| --- | --- |
| **Summon coordinates staffing** | Discuss staffing with the owner who knows the goal while directory and configuration work runs in parallel. |
| **One core main conversation per member per room + parallel resumable work conversations** | Conversation, intent interpretation, proposals, and direction calls live in one core main conversation per member per room. Team management (`team_management`), progress tracking (`progress`), and deep research (`research`) run in parallel resumable internal work conversations without blocking each other. |
| **Independent Bot judgment with multi-target Fast Read** | Lead-first waiting is removed. Specialists can answer directly, investigate independently, and challenge Summon. Code consolidates routine progress and heartbeats first, waking models only on changes that actually call for judgment. |
| **One continuous ADE thread per coupled engineering effort** | Consequential AI-introduced choices surface in the room for peer scrutiny or small prototypes before broad implementation begins. Requirement changes and corrections flow back to the same work-engine (ADE) session with explicit version deltas while leaving implementation mechanics to the executor. |

> ADE here means an external work engine that can continue a project across turns, such as Codex, Claude Code, Antigravity, Grok Build or OpenCode.

---

## 2. Roles and specialist reuse

### 2.1 Who joins a room

| Built-in role | Held by | Responsibility & authority |
| --- | --- | --- |
| `group-lead` | **Summon (SuperBot)**, the standing lead | Communicates directly with the user, separates inquiry (`inquiry`) from execution authority (`execute`), and coordinates goals and delivery. Runs parallel `team_management` work conversations to search the directory, reuse existing specialists or create long-term roles, maintain all non-system specialists' instructions, `public_duty`, `skills/`, and `scripts/`, manage global host experience/profile, and run local work-engine maintenance in the system room. |
| `default` | Long-lived domain specialists | Own a concrete domain over time, keeping durable craft in `public_duty` and instructions, accumulating personal skills and experience, and delivering assigned work. Retain independent watch registration (`register_watch`) and direct objection rights (`object_decision`) without needing the proposer's permission. |

Rooms can reuse the same specialist or create dedicated ones. Per-room conversation contexts remain isolated so unrelated threads never bleed together, while each member retains one coherent identity, skill set, and on-demand read-only visibility across shared knowledge and ordinary group history (including archived group rooms), whereas speaking, writing, wakeups, and task ownership stay strictly scoped to active rooms where the member participates. [Role definitions](../capabilities/bot-management/roles.mjs) · [Bot service](../capabilities/bot-management/service.mjs) · [Room lifecycle](../capabilities/chatroom/room-lifecycle.mjs)

### 2.2 When to create a member

A request to establish a reusable video workflow raises a staffing question. The right choice depends on existing ownership.

| Existing ownership | Choice |
| --- | --- |
| No video specialist inside or outside the room | Summon checks the team directory, creates one suitable long-term specialist role, adds them to the room, and hands off a concrete first task. |
| A matching specialist already exists outside the room | Summon invites that specialist under the same member ID (isolating foreign-project paths automatically) and hands off the work instead of creating a duplicate. |
| The video specialist in the room has explicitly taken ownership | No duplicate role or invitation; membership stays unchanged while peers remain free to raise independent design objections if needed. |

### 2.3 Four-layer isolation for clean cross-project specialist reuse

Earlier reused specialists could accidentally carry repository paths or product rules from a previous project into a new room. The runtime now separates member context into four strict layers:

1. **Durable craft & long-term identity**: Role capability, methodology, and explicit user-stated long-term boundaries stay with the member.
2. **Personal experience & skills**: Reusable workflows stored in `skills/`, `scripts/`, and `.local/memory/`. Summon can revise non-system specialists' instructions and skill files when prompted by real lessons, cross-project drift, role mismatch, or user requests.
3. **Project-bound rules and paths**: Repository paths, attached workspaces, Room Project Playbooks (`memory/rooms/<shortKey>.md`), and `knowledge/projects/<slug>/` stay bound to their project/room and are delivered as **directory + concise summary + full readable file handle** on demand (natural-language regex stripping of specialist instruction lines is removed).
4. **Scoped temporary focus & independent watches**: Summon can assign versioned per-room temporary focus via `manage_field(action: "set_temporary_focus")`, delivered incrementally via `state_diff` and cleared explicitly when the matter concludes—without touching other rooms where the specialist works or busting static prefix caches. Specialist-owned watches (`register_watch`) and direct objection paths (`object_decision`) are platform-protected and cannot be erased or suppressed by a convenor. [Identity assembly](../bot/src/agent/system-prompt.mjs) · [Focus, watch & objection actions](../capabilities/platform/field-actions.mjs) · [Focus and watches](../capabilities/platform/field-focus.mjs) · [Objections](../capabilities/platform/field-decisions.mjs)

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


### How progress and research return to main chat

`room_state_summary` assembles members, workspaces, goals, live sessions, objections and delivery revisions from records. Research can examine originals in a real workspace or use a read-only session. Conclusions return to main chat so that the researcher and owner do not make conflicting commitments.

## 4. Independent Fast Read, Multi-Target Routing & Peer Dissent

### 4.1 Deterministic code first, model judgment only when it can change a decision

1. **Code handles deterministic bookkeeping**: Routine commands, heartbeats, unchanged states, and automatic retries update activity timestamps and counters directly without invoking Fast Read or an observer model. Explicit stops reach affected executors first; direct `@`-mentions and explicit replies route straight to the addressed member. [Code-first task observer](../bot/src/runtime/task-observer.mjs) · [Execution receipts](../capabilities/platform/execution-receipts.mjs)
2. **Multi-target routing**: Fast Read asks **“Which decision could change if this member thought once more?”** and emits a list of destinations and actions (an empty list means listen quietly):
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


- Members read independently. A new piece of decisive evidence can warrant intervention even when another member owns the work.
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

## 6. Preserving evidence in long conversations

Context windows are finite. Assembly needs to keep current instructions, corrections, stops and pending actions together with their receipts. A tool result on its own may lose the revision of the brief it answered. Oversized material needs a readable path to the full source.

An image reviewed yesterday may have been replaced today. Tracking the version seen and its current availability helps explain a past decision without treating old observations as fresh evidence. Model accounting likewise distinguishes requested reasoning effort from provider receipts.

## Further Reading

- [System Architecture](ARCHITECTURE.md) (dual-workspace model, three-scope memory, and state ownership)
- [Model Routing & Execution Connections](MODEL_CONNECTIONS.md) (purpose routing, deep resolver, and equal work engines)
- [Proactive Assistance & Attention Architecture](PROACTIVE_ASSISTANCE.md) (L1–L5 initiative, mandates, and attention scheduling)
- [Security & Credentials Architecture](SECURITY_ARCHITECTURE.md) (`vault.enc`, HTTP Secret Broker, and unified redaction kernel)
- [Real-World Production Cases & Telemetry](REAL_WORLD_CASES.md)
