English | [简体中文](INFERENCE_SPEED.zh-CN.md)

# Speed controls for chat and work engines

You might want an immediate answer in a room while a build runs overnight at standard speed. The two requests can use different accounts and quotas. Summon therefore lets you choose a speed separately for chat, an engine in a room, or a single job.

## Choose the scope

On Web and desktop, open the lightning bolt next to the composer. You can also tell Summon “Enable Fast only for Codex in this room.” Review any additional cost before authorizing it. The connection, protocol and model determine which of Standard, Fast and Ultra Fast are available.

| What to accelerate | Setting | Effect |
| --- | --- | --- |
| Chat in this room | `room_chat` | Applies to the matching chat connection. Check the panel for a pause if the connection or billing changes or the model lacks the tier. |
| One engine in this room | `room_engine` | Sets the room default for that engine. Explicit Standard can override a local Codex speed preference. |
| One job | `task_engine` | Binds to a task or session and takes precedence over the room engine setting. Useful when only one deliverable is urgent. |

Room settings persist until you turn them off. Turning off acceleration affects subsequent requests. A request in flight can still be billed at its original tier. If the bolt stays visible after you turn off one item, check other scopes and inherited settings.

Without a scope, “turn on Fast” refers to main chat in this room. Task settings clear on completion or cancellation.

## Why quota advice leaves the choice to you

Near a quota limit, finishing an urgent report may matter more than saving the next unit of usage. The [attention system](PROACTIVE_ASSISTANCE.md) considers quota changes and work progress when deciding whether to interrupt. You can turn acceleration off, keep it on or dismiss the advice. Advice refers to a particular settings revision so an old card cannot switch off a new activation.

The panel shows quota windows, balance and reset credits when available. Missing data stays unknown and stale data is flagged for refresh. Advice neither redeems a credit nor starts a timer to switch off acceleration.

The [speed and advice illustration](assets/inference-speed-en.svg) uses example numbers and conceptual layouts to distinguish the two.

## Which tier did a request use?

The bolt shows a preference. At dispatch, the runtime chooses parameters based on the model's capabilities. The provider may confirm acceleration, report Standard or omit the tier. Check the scope, outgoing parameter and receipt in that order. Queue time and output length also affect elapsed time.

[Settings and cost consent](../capabilities/platform/speed-settings.mjs) · [Tier selection](../capabilities/platform/speed-resolution.mjs) · [Receipts](../capabilities/platform/speed-receipts.mjs) · [Advice](../capabilities/platform/speed-advice.mjs) · [Panel](../web/frontend/app/inference-speed.js) · [Model connections](MODEL_CONNECTIONS.md)
