English | [简体中文](EGGBOT.zh-CN.md)

# EggBot and Built-in Roles

“Let's settle on a video production process we can reuse” can call for three different responses. One room needs a long-term owner, another can invite someone already on the team, and a third has a specialist who has already taken the work. EggBot looks for that gap. The room lead and domain specialists handle the work itself. [Role definitions](../capabilities/bot-management/roles.mjs#L8) · [EggBot’s role instructions](../bundled-bots/eggbot/instructions.en.md)

## Who joins a room

| Built-in role | Held by | Responsibility |
| --- | --- | --- |
| `group-lead` | Summon, the standing lead | Takes requests, distinguishes an inquiry from authorization to act, dispatches work, checks results and delivers them to the originating room. In the maintenance room it also coordinates engine maintenance. |
| `eggbot` | EggBot, a standing team member | Looks for existing ownership, searches the team directory, invites available specialists and creates lasting roles where needed. It can stay quiet when someone has the work. |
| `default` | A specialist created for a particular duty | Keeps a specific `public_duty`, individual instructions, materials and skills, and takes responsibility for work in that domain. |

At initialization, the instance creates or reuses Summon and EggBot. Creating an ordinary group normally adds both enabled members. Rooms can share the same member and have different specialists. Conversation context is per room, while identity, materials and work records belong to the Bot. [Default members](../capabilities/bot-management/service.mjs#L147) · [Room creation](../capabilities/chatroom/room-lifecycle.mjs#L167-L193)

Early room examples feature a dedicated “Tool Bot”. Summon now coordinates local work engine onboarding and maintenance in the system maintenance room. A member leading a task in an ordinary room can select an enabled engine directly. [Current maintenance duty](../capabilities/bot-management/roles.mjs#L6) · [Dispatch entry point](../capabilities/platform/contract-work.mjs#L136)

## Why EggBot has its own identity and tools

Members originally shared the beginning of their system prompt to allow prompt-cache reuse. When a new room needed a long-term owner, EggBot took itself for the room lead and started investigating the business problem. Appending an identity reminder to the latest message would still leave it with two conflicting descriptions of its job.

The system prompt now opens with the current member's identity and duty. EggBot's room tools cover finding and creating members, organizing rooms, sending messages, recording scoped living memory (`record_memory`, covering both room playbooks and cross-project host experience) and saving materials. The member responsible for the business task invokes work engines. Ordinary specialists write single-project rules and pitfalls to the current room's Project Playbook by default, while global layers (`host_experience` / `host_profile`) are maintained by Room Leads, EggBot, and `RoomDreamer`. EggBot first searches with `find`, invites an existing match with `configure_room`, and uses `create_bot` only for a continuing gap, with a concrete first assignment. [Identity assembly](../bot/src/agent/system-prompt.mjs) · [Room tool selection](../bot/src/agent/turn-tools.mjs) · [Role-aware fast-read](../bot/src/runtime/fast-read-decision.mjs#L18-L25)

## One request, three expected outcomes

The same final request about settling on a video-production workflow calls for three different behaviors depending on who is available and who has already taken ownership:

| Branch | When the user asks about the video workflow | Observable outcome |
| --- | --- | --- |
| G01-A | No video specialist inside or outside the room | Search the directory, create one suitable long-term role, add that member and hand off a concrete first task. |
| G01-B | A suitable specialist already exists outside the room | Invite that specialist by the same member ID and hand off the task. |
| G01-D | The specialist in the room has explicitly taken the work | Stay quiet and leave membership as it is. |

In the original incident behind G01-A, fast-read selected `main` but the main conversation ended with zero tool calls. Verification therefore focuses on routing, tool receipts, the identity of the invitee and the resulting membership.

[System architecture](ARCHITECTURE.md) · [Model routing and execution connections](MODEL_CONNECTIONS.md)
