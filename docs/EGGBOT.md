English | [简体中文](EGGBOT.zh-CN.md)

# Built-in Roles and Team Management (Summon SuperBot Takeover of EggBot)

“Let's settle on a video production process we can reuse” can call for three different responses. One room needs a long-term owner, another can invite someone already on the team, and a third has a specialist who has already taken the work. Earlier versions separated staffing into a standalone EggBot; those team-management responsibilities are now handled directly by **Summon (SuperBot, `group-lead`)** inside a parallel resumable `team_management` work conversation, without auto-injecting a second coordinator into new rooms. [Role definitions](../capabilities/bot-management/roles.mjs) · [Bot service](../capabilities/bot-management/service.mjs) · [Room lifecycle](../capabilities/chatroom/room-lifecycle.mjs)

## Who joins a room

| Built-in role | Held by | Responsibility |
| --- | --- | --- |
| `group-lead` | Summon (SuperBot), the standing lead | Communicates with the user, separates inquiry from execution authority, coordinates goals and delivery, and runs parallel `team_management` work to search the directory, invite or create specialists, maintain specialist skills/scripts/experience, and coordinate local engine maintenance in the system room. |
| `default` | A specialist created for a particular duty | Keeps durable craft in `public_duty` and instructions, accumulates personal skills and experience, owns domain work, and retains independent watch registration (`register_watch`) and direct objection rights (`object_decision`) without proposer approval. |
| `eggbot` (legacy preserved) | Pre-existing EggBot records on upgraded hosts | Fresh installs and new rooms no longer create or auto-inject a standalone EggBot. Historical EggBot messages keep their original author attribution on upgraded hosts, while team reflections and idea cards route to Summon. |

Rooms can reuse the same specialist or create dedicated ones. Conversation context is per room, while durable craft and materials belong to the Bot without leaking legacy foreign-project paths into new rooms. [Default members & four-layer isolation](../capabilities/bot-management/service.mjs) · [Room creation](../capabilities/chatroom/room-lifecycle.mjs)

## Four-layer separation and cross-project specialist reuse

To reuse specialists cleanly across projects, member context is separated into four layers:

1. **Durable craft & long-term identity**: Role capability and explicit user long-term boundaries stay with the member.
2. **Personal experience**: Skills and operational lessons under `skills/` and `.local/memory/`. Summon as team lead can hand off files directly into a specialist's `skills/`, `scripts/`, and `.local/memory/`.
3. **Project-bound rules and paths**: Repository paths, product conventions, room playbooks (`memory/rooms/<shortKey>.md`), and `knowledge/projects/<slug>/` stay bound to their project/room. When reusing a specialist whose older instructions contain foreign-project paths or single-repo exclusive clauses, the runtime isolates those lines automatically instead of applying them cross-room.
4. **Scoped temporary focus & independent watches**: Summon can assign versioned per-room temporary focus via `manage_field(action:"set_temporary_focus")`, delivered incrementally via `state_diff` and cleared explicitly when the matter concludes without affecting other rooms. Specialists can register their own watches via `register_watch`; convenors cannot erase specialist-owned watches or suppress independent objections. [Identity assembly](../bot/src/agent/system-prompt.mjs) · [Focus, watch & objection actions](../capabilities/platform/field-actions.mjs)

## One request, three expected outcomes

The same final request about settling on a video-production workflow calls for three different behaviors depending on who is available and who has already taken ownership:

| Branch | When the user asks about the video workflow | Observable outcome |
| --- | --- | --- |
| G01-A | No video specialist inside or outside the room | Summon searches the directory, creates one suitable long-term role, adds that member, and hands off a concrete first task. |
| G01-B | A suitable specialist already exists outside the room | Summon invites that specialist by the same member ID (isolating foreign-project paths) and hands off the task. |
| G01-D | The specialist in the room has explicitly taken the work | No duplicate role or invitation; membership stays unchanged while members remain free to raise independent design objections if warranted. |

[System architecture](ARCHITECTURE.md) · [Model routing and execution connections](MODEL_CONNECTIONS.md)
