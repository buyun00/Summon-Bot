English | [简体中文](ATTENTION_SURFACE.zh-CN.md)

# The main room, focus topics and projects

“What should I pack for Shanghai next week?” might take one answer or grow into days of itinerary changes. Creating a project for every question fills the list with one-off rooms. Keeping everything in the main room interleaves ticket changes with unrelated work. Summon lets a conversation start in place, gain its own context, then grow into a project in the same room.

## How a thread gets its own space

1. **The main room (`hub`)** is the starting point. Detachment selects messages by ID so unrelated messages interleaved with the topic can stay behind.
2. **A focus topic (`focus`)** receives the selected messages in order. The room service remaps replies and references within the selection and records their origin. It folds the originals out of the main timeline and model context, leaving a `focus_handoff` signpost. This keeps the topic discoverable and avoids two conversations taking up the same request.
3. **A project (`project`)** supports ongoing work. An attached workspace, additional members, an active execution goal or messages from the user on at least three local dates can prompt a suggestion to promote. The user can dismiss it. Promotion updates the room in place, preserving messages and workspace.

## Why visibility is separate from room type

A project can go quiet and a temporary topic can be urgent. `room_lifecycle` describes purpose, `shelf_policy` controls visibility, and `shelved_at` records when a room was put away. Shelved rooms remain accessible in the room assistant. Archiving and deletion are separate actions.

| Policy | Behavior |
| --- | --- |
| `auto` | Activity and outstanding work govern shelving. A direct message can bring the room back. |
| `pinned` | Keep visible. Unpin before shelving manually. Built-in system rooms are protected. |
| `quiet_background` | Move into the background and stay there across ordinary messages and scheduled revisits. |

Automatic shelving reuses evidence times and decay from the [attention system](PROACTIVE_ASSISTANCE.md). The default half-lives are 24 hours for focus topics and seven days for projects. An activity score below 0.25 qualifies for cooling. Above five focus topics, the system also looks for eligible rooms to put away. Protected work can take the count above five.

**Keep the entry visible while work or a response is pending.** Live sessions, runtime activity, active or waiting tasks, unanswered cards, locked stage gates, unread replies and results awaiting display all inform that decision. Automatic shelving also skips a room the user is viewing. A delivery awaiting review can stay visible through a quiet weekend.

## Returning at the right time

If a train schedule becomes available on Thursday, a room can carry a `resurface_at` time and a reason. When due, the platform considers room policy, recent user activity and expiry before waking the owner. It can skip a topic the user has already revisited. A revisit prompts reassessment. Actions such as buying tickets still require the appropriate authority.

[Detachment and message mapping](../capabilities/chatroom/service.mjs) · [Promotion and shelving](../capabilities/chatroom/room-lifecycle.mjs) · [Activity and protection](../capabilities/platform/attention-surface.mjs) · [Web controls](../web/frontend/app/attention.js) · [Android room state](../android/app/src/main/java/org/lin0/relay/RoomModels.kt) · [iOS room state](../ios/Summon/Models/SummonModels.swift)
