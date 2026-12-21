[简体中文](INFERENCE_SPEED.zh-CN.md) | English

# Controlling inference speed in a room

**Design proposal · Not implemented.** Based on Summon Bot 0.9.14. The times, allowances and banked resets shown are examples. The default scope is a product recommendation.

**“Turn on fast mode” stays in effect until the user turns it off.** A small bolt and tier remain beside the room title. The attention system weighs quota refreshes, available banked resets and the user’s plans when deciding whether to offer advice. A suggestion never changes speed or spends a reset.

![Light desktop view with Fast, allowances and an off button, alongside a dark mobile suggestion to keep or turn off Ultrafast](assets/inference-speed-en.svg)

## A typical interaction

1. In Product, the user says “Turn on fast mode.” If the connection supports Fast and the user has authorized the cost, the lead replies “Fast is set for this room’s main chat. Requests may use more of your plan. Tap the bolt to turn it off.” The next eligible request uses the setting.
2. Normally the header shows just `⚡ Fast`. Open it to see the scope, model, last reported tier, remaining allowance and reset time for each window, known banked resets and the off button. Inactivity, restarts, device changes, scheduled quota refreshes and the decay of a tension all preserve the user’s choice.
3. In Research, the user asks to save capacity for a 16:00 integration session. With 9% left in the five-hour window, a refresh at 17:40 and one banked reset that could be saved for that session, Summon might suggest turning off Ultrafast here. The user can choose **Keep on** or **Turn off Ultra**. Ignoring the suggestion leaves the setting unchanged.
4. The off button sends a command directly to the host without another model call. On confirmation, clear that badge and its suggestion. For an in-flight request, show “Off for future requests. Requests already sent may still be billed at the previous rate.” The existing stop action remains available for the task.

## One control and two places to see it

| Location | Display and interaction |
| --- | --- |
| Room header | A small amber `⚡ Fast` or `⚡ Ultra` pill sits beside the centered title as a separate button. Add “Tip” when advice is available. Tapping the title still opens room details. Preserve the timer, back button and filters. Standard speed takes no space. |
| Conversation list | Put a small matching bolt after the name on the Summon card, Focus rows, project rooms and pinned entries. Keep unread counts, pending confirmations and activity dots. Selecting a row still opens the room. |
| Collapsed or hidden rooms | When accelerated rooms are hidden inside folded topics, a folder or the room assistant, label the corresponding entry `⚡ 2 rooms`. Count distinct rooms visible to the viewer. Expanding the entry reveals the affected rooms. |
| Phones and narrow windows | Shorten long titles first. Preserve the tier where possible. In tight spaces retain the bolt with an accessible label and reduce the tip indicator to a dot. Tap for a bottom sheet. Reserve at least 44 pt on iOS or 48 dp on Android for touch. |

Use the existing light paper and dark glass themes. Pair a monochrome vector icon with text. Keep the badge still and leave the send button and room card colors unchanged. Support keyboard focus and Escape to dismiss. A screen reader can announce “Main chat, Fast enabled, one quota suggestion, review or turn off.”

## When to interrupt the user

The same 9% remaining might call for silence or a timely suggestion. The percentages and times below illustrate reasoning. They do not set program thresholds.

| Allowance and task context | Appropriate response |
| --- | --- |
| The short window resets soon, weekly capacity is ample and the user has a deadline. | Remain quiet. If needed, refresh the snapshot after the reset to verify that capacity recovered. |
| The short window resets soon, but the weekly allowance takes days to recover and several large jobs are planned. | Identify the weekly constraint and suggest moving lower-priority tasks back to standard speed. |
| The user wants to save capacity for the next job, acceleration is still consuming a significant share and replenishment options are limited. | Explain the conflict in one sentence. Offer “Keep on” and “Turn off for this room.” Mention only aggregate shared usage from other rooms. |
| An applicable banked reset expires soon and a significant task is coming up. | Show the expiry, eligibility and next natural reset. Offer “View resets.” The user decides whether to redeem one. Keep resets separate from allowance percentages. |
| The user asked to prioritize speed or just selected “Keep on.” | Avoid repeating the same advice. Reconsider if priorities, task plans, available resets or quota risks change. |
| The room has been idle and no usage has accrued. | Leave the bolt visible and stay quiet. Reassess when the user starts more work. |
| A snapshot is stale, only a balance is known or reset details are unavailable. | Try refreshing available data. Label unknowns clearly. The other evidence can still support a suggestion. |

### From quota changes to a suggestion

1. **Collect facts.** The [usage service](../capabilities/models/service.mjs) already emits `models.usage` and [groups shared allowances](../capabilities/models/quota-summary.mjs). Keep remaining capacity, reset time, observation time and freshness for each relevant window. Consider recent consumption, concurrent use of the same account, user priorities, deadlines and explicit requests to reserve capacity. Do not project consumption across a reset or predict a precise exhaustion time from weak evidence.
2. **Add banked reset data.** The [current Codex reader](../capabilities/models/account-usage.mjs) extracts windows and balances. It does not yet collect banked resets. After matching the account, use [Codex App Server](https://learn.chatgpt.com/docs/app-server) `account/rateLimits/read` for `rateLimitResetCredits.availableCount` and any available `credits[].expiresAt`, type and status. Use the reported count because details may be incomplete. Missing data means unknown. A balance or a count alone cannot establish which window a reset would cover. See [how Codex resets work](https://help.openai.com/en/articles/20001498-how-resets-work-in-codex).
3. **Merge related evidence.** Represent it as a private `interaction` tension under `room.work` in [AttentionField](../capabilities/platform/attention-field.mjs). Group by shared allowance and actual risk. Bind to authorized rooms and tasks. Quota updates, changes to work, user instructions and changes in reset availability can add evidence. Repeated snapshots should not cause repeated wakes. Coordinate one reminder across a shared account without broadcasting other rooms’ content, account identifiers or detailed reset records.
4. **Let the model judge relevance.** Reuse the [scheduler](../capabilities/platform/attention-scheduler.mjs), [activation mechanism](../capabilities/platform/activation-nerves.mjs) and [Pulse Glance](../bot/src/runtime/pulse-glance.mjs). The model can stay quiet, schedule another look or wake the lead. Time reviews around a natural reset, a banked reset’s expiry or a task milestone. `next_check_at` controls review timing only. It has no authority to change speed. Respect proactive messaging preferences and background spending limits. Avoid a separate model decision for every request.
5. **Choose the right surface.** Keep ordinary suggestions in the bolt panel. When the user needs to decide, the lead can offer one actionable message through an appropriate private channel. Keep the passive indicator if proactive messages are disabled. Recheck settings revision and quota before delivery. Record why the user chose to keep speed on, withdraw obsolete advice, and prevent an old card from turning off a later activation.

## Scope of a request

The model interprets user intent in context. The program handles structured choices without keyword matching. Reuse existing permissions and spending authorizations.

| User request | Proposed behavior | Badge |
| --- | --- | --- |
| Turn on fast mode | Fast for the user-initiated main chat in this room until the user turns it off. | `⚡ Fast` |
| Speed up just this Codex task | Bind the choice to this task and engine, including resumptions. Clear on completion or cancellation. Identify the corresponding row in the work drawer. | `⚡ Fast · Task` |
| Use Ultrafast in this room | Save Ultrafast for this room’s main chat when model support, permissions and spending authorization allow. | `⚡ Ultra` |
| Turn off fast mode | Clear acceleration for this room and explicitly request standard speed for subsequent eligible requests. If the user names one task, clear only that choice. | Hide after host confirmation, or update if other settings remain |

When a topic moves to Focus, a project opens or someone replies across rooms, resolve the actual destination and task. New rooms start with their own settings. An explicit task choice can follow the same task. Main chat settings do not extend to fast reads, memory work, observers or work engines. Show concurrent settings as one `⚡ 2 active` badge. List each target, tier and off action in the panel and offer “Turn off all in this room.”

## Settings and actual usage

The badge describes the speed selected for future requests. The panel separately shows **the latest result for the same connection, model, purpose and settings revision**. An idle badge should not suggest ongoing billing. Show “Last request used Fast” only when the provider reports it.

| Situation | Display |
| --- | --- |
| Saved, no requests yet or no provider feedback | Keep the selected tier and scope. Show “Waiting for first request” or “Actual tier unavailable.” Do not estimate a tier from elapsed time. |
| Requested Fast, received standard processing | Add an outlined warning icon. Show “The last request ran at standard speed. Fast will be requested again next time.” |
| Unsupported tier, insufficient access or a different model required | Preserve the previous choice if activation fails. Explain why and show alternatives. Switching a connection, model, effort or billable tier requires authorization. If eligibility is lost later, show “Acceleration paused” with an option to clear it. |
| Engine inherits an external speed setting | Label known inherited values “From engine settings.” Turning it off overrides only subsequent requests in this room. Leave machine-wide settings intact. If an override is unavailable, explain why and keep the reminder visible. |
| Offline, off action failed or outcome unknown | Keep the last known state with “Sync pending” and a retry action. Reconcile with the host after reconnecting. Wait for confirmation before showing success. |

Use the billing terms that apply, such as “May use more of your plan” or “Billed separately.” Omit amounts when rates are unknown. A speed multiplier does not establish a price multiplier. If the requested model or scope would cost extra and authorization is missing, explain the impact before the first affected request and wait for the user's choice.

## Integration with Summon Bot

- **Lead and settings.** Extend [manage_settings](../capabilities/platform/contract-management.mjs) with read, set and clear operations. Give the off button direct access to the same host action. Scope each choice by node, room, purpose and optional task. Bind the authorized connection, protocol, model, speed and revision. Conditional writes prevent a stale device from undoing a recent off action. Shared [model routing](../capabilities/models/routing.mjs) continues to select model and effort. Existing `tier: "fast"` retains its lightweight work preset meaning.
- **Discovery.** Discover speeds per connection, account access, protocol, model and tool. Prefer capabilities reported by the engine or provider. Distinguish supported, unsupported and unknown. Avoid inferring support from model names or sending billable discovery requests automatically.
- **Dispatch.** Adapt [chat requests](../bot/src/agent/provider.mjs) and the [Codex engine](../bundled-engines/codex/bridge.mjs) independently. Resolve the current choice before every initial request, resumption, retry and return to standard. Prefer per-turn controls to prevent settings leaking through a shared daemon or continued thread. Account for inherited engine defaults when the user turns acceleration off.
- **Reporting and sync.** Record the user selection, wire value, reported tier and reason separately in the [usage ledger](../bot/src/agent/usage.mjs) or engine session. Use a shared host snapshot for the list, details and work drawer. Preserve unknown results. Sync only room and task summaries the viewer is authorized to see.

| Example | Adapter behavior |
| --- | --- |
| [Codex App Server](https://learn.chatgpt.com/docs/app-server) | Use `serviceTierForTurn` for a single turn and `default` for explicit standard speed. Map Fast and Ultrafast using [tiers advertised by the model](https://learn.chatgpt.com/docs/config-file/config-reference). Verify the subscription chat protocol independently. |
| [Claude API and Microsoft Foundry](https://platform.claude.com/docs/en/build-with-claude/fast-mode) | Direct requests use `speed` and read `usage.speed`. Foundry uses a dedicated deployment. Select that deployment only with a known mapping and authorization. |
| [Gemini Priority](https://aistudio.google.com/docs/priority-inference) and [OpenRouter routing](https://openrouter.ai/docs/guides/routing/provider-selection) | For Gemini, distinguish priority and standard processing from the response. OpenRouter can rank providers by throughput. Label these “Priority processing” and “High-throughput routing” without promising a fixed speedup. |

**Suggested first release** combines speed settings, persistent indicators, manual shutoff and quota advice through the attention system. Start with the eligible Codex chat and work engine paths. Extend to other providers as capabilities are discovered. Banked resets are read-only. Redemption and automatic speed changes are outside this proposal.

Client integration points include the [Web / Tauri header](../web/frontend/app/chat.js), [conversation list](../web/frontend/app/conversation-list.js), [hub and folded topics](../web/frontend/app/sidebar.js), [shared Lite frontend](../desktop-lite/frontend/build.mjs), [iOS chat](../ios/Summon/Views/ChatView.swift) and [list](../ios/Summon/Views/ConversationEntriesView.swift), [Android chat](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) and [list](../android/app/src/main/java/org/lin0/relay/HomeConversations.kt). See [Model routing and execution connections](MODEL_CONNECTIONS.md).
