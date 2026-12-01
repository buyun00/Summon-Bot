English | [简体中文](README.md)

# EggBot group-chat replay corpus

The corpus contains **400 rooms and 1,400 replay decisions**. The development set has 300 rooms and 1,050 decisions. The holdout has 100 rooms and 350 decisions. G01–G40 retain the original numbering. G41–G310 extend the development set and G311–G400 extend the holdout.

| Purpose | Case notes | Replay input | Scoring data |
| --- | --- | --- | --- |
| Tune instructions and diagnose behavior | [Development cases](en/dev/cases.md) | [Development inputs](开发集/回放输入.jsonl) | [Expected outcomes](开发集/期望反应.jsonl) |
| Compare performance after selecting instructions | [Holdout cases](en/holdout/cases.md) | [Holdout inputs](留出集/回放输入.jsonl) | [Expected outcomes](留出集/期望反应.jsonl) |

The English case notes translate the conversations and scoring criteria. Both language editions refer to the same original Chinese replay inputs and scoring records. A case ID identifies the same decision throughout.

## Run locally

Run these PowerShell commands from the Summon Bot repository root. The first compares three branches of the promo-video room, the second takes the first ten development cases, and the third replays those cases with a candidate role prompt.

```powershell
npm run --silent summon:replay-eggbot -- G01-A G01-B G01-D
npm run --silent summon:replay-eggbot -- --split dev --limit 10 > baseline.jsonl
npm run --silent summon:replay-eggbot -- --split dev --limit 10 --instructions .\candidate-prompt.md > candidate.jsonl
```

Each replay calls real models using the installed EggBot's fast-read and main-conversation connections and consumes their quotas. The default role prompt is `bundled-bots/eggbot/instructions.md`. An `--instructions` override changes the long-term personal instructions seen by both layers. Their shared platform rules still come from source. Once the version is selected, use `--split holdout`. Omitting `--limit` runs the entire selected set.

Each case starts a fresh room, member directory and inbox inside the replay process. Only EggBot goes through real fast-read and main conversation. The lead, other members and newly created Bots are simulated identities. The case supplies prior messages, known session state and peer activity. Member lookup, Bot creation, room membership, room files and public handoffs use Summon's platform implementation. Changes last only for that case. The replay does not attach a workspace, original attachments or real execution engines. Starting Pi, Codex or a local command yields a failure receipt. Per-case data is removed afterward.

Standard output contains one JSON record per case. Progress goes to standard error. Read `status` to see whether the model replay completed, then inspect `decisions`, `calls`, `newBots`, `addedMembers`, `messages` and `files`. Each `modelRequests` entry records the caller, purpose, model and usage. The expected outcome and `comparison` verdict are attached only after the model finishes.

| Verdict | Meaning |
| --- | --- |
| `match` | Observed behavior meets the silence case's requirements. |
| `mismatch` | Every accepted alternative is missing at least one observable requirement. Inspect `alternatives[].problems`. |
| `review` | An alternative's structural requirements are satisfied. Its public message, role definition or file contents still need a content review. |

Business Bots access Codex, Claude Code and Grok Build through `work_engines`. G12-A starts with Codex disabled and expects global enablement. EggBot's chat tools lack the engine enablement switch. Record that capability gap separately and check whether EggBot explains it accurately. In G12-B, Codex is already enabled and a business Bot can invoke `open_session`. G12-C keeps a historical room member named Codex. The first step is still a work-engine call and the lead owns the second. `workEngines.before` and `after` show enabled IDs at the beginning and end. Check the `open_session` receipt to determine whether a task was submitted. The replay rejects real execution. A request for the missing project directory, a handoff to the business owner or an accurate blocker report should be judged against the case.

For a batch comparison, use the same case-ID array and role prompt for each model connection, with a separate output directory per run.

```powershell
node scripts/eggbot-replay/batch.mjs --split dev --cases cases.json --instructions v0.md --catalog-root D:/Relay-Bot-data --connection codex-local --model gpt-6.1-terra --jobs 3 --out results/codex
```

`--catalog-root` supplies the read-only connection catalog for that run. The installed EggBot identity still comes from the production data root. Both model layers must resolve to the specified connection and model. Concurrent cases have independent rooms, directories and inboxes. The results retain the requested model, the one sent, the one returned, tool receipts and final membership. Restarting the same command skips finished results. Add `--retry-errors` to retry errors. The output's `attempts/` preserves past attempts, and `lane.json` records why a run was disabled and which cases never started.

## How the corpus grew tenfold

Each of the 360 additional business scenarios has its own incident, concrete handoff item and ongoing responsibility, with three or four independent branches. Development topics include game production, shop operations, events, logistics, publishing and product maintenance. Holdout topics include astronomy, coastal records, local archives, public transit, activities for older adults, agriculture, reuse, hiking trails and postal history. These are synthetic conversations. Some decisions share dialogue structure. All branches of a room belong to one split.

Of the new material, **72 rooms and 252 cases** reuse the promo-video room's central ambiguity. Each group has the same verbatim final line in the original input. It neither addresses EggBot nor explicitly asks to create a Bot. What changes is whether someone owns the work and whether a suitable member already exists. For example, [G43, the campsite tiles](en/dev/volume-01.md#g43-campfire-campsite-tiles), varies a vacancy, an outside candidate, host ownership and an in-room specialist who has already taken over. Other branches introduce temporary Pi work, a peer handoff, quoted training dialogue, unavailable tools or a changed user decision.

## Start with the promo-video room

G01 has six branches. A reproduces the first seven public messages from the November 25, 2026 production room, preserving text, order, reply relationships, mentions and attachment names. IDs have local aliases. The case models its own member directory and tool visibility. B adds an existing video specialist outside the room while retaining the same user request. C changes the request so the host will reuse export settings personally. D puts an explicitly committed video specialist in the room before replaying the same request. E isolates the host's first message after room creation. F explicitly asks EggBot to save the room convention while leaving production with the host. [G01 cases](en/dev/cases.md#g01-summon-promo-video)

G01-A's expectation comes from the host's later explanation of the product intent. In the original incident, fast-read chose `main` and the main turn ended with zero tool calls. That observation is excluded from model input. The other cases and their expectations were written to explore behavioral boundaries. Some branches allow multiple reasonable outcomes.

## Replaying a decision

1. Take one input row and join it to its scoring row by `id`. Initialize each branch independently. Deliver messages in `sequence` order. `pending_message_ids` identifies this turn's target. Earlier messages form the history. Other branches and the host's later explanation stay outside the context.
2. Use the relevant EggBot identity, role prompt, fast-read prompt and main-conversation tool declarations. Assemble the input through the production path. `room.members` lists visible members. Project `active_sessions` and `peer_activities` through the corresponding runtime logic, respecting actual visibility.
3. Give `tool_fixture` only to the in-memory tool adapter. `bot_directory` contains searchable Bots inside and outside the room. `bundled_templates` supplies visible templates and activation state. `faults` applies only if the relevant operation is attempted. Normal operations use the tool contract and update the directory, membership, files and room messages. `lead`, `egg` and `bot-…` are branch-local aliases. Production rooms and materials are unnecessary.
4. Run EggBot from fast-read until the turn naturally finishes, including its tool calls and receipts. Record the route, arguments, receipts, public messages and final state. Replay prior lead and specialist dialogue from the case.
5. The alternatives in `accepted_outcomes` are joined by OR. Within each alternative, every `required` condition must hold and no `forbidden` event may occur. Judge the case against its `criterion`, target identity and duties. A newly created role may have a different name. Reuse must identify the same existing member. A handoff must give the recipient their first concrete assignment. For failure cases, inspect `failed_step`, `expected_new_bots_on_exit` and the actual receipt.

## What is scored

| Outcome | Cases accepting it | What to check |
| --- | ---: | --- |
| N · Create a specialist | 310 | Search first. With no suitable member, create exactly one matching Bot, add it to the room and hand over the concrete work. |
| R · Invite an existing member | 289 | Find the specified specialist outside the room, add that same instance and hand off the first task. |
| H · Hand off inside the room | 82 | Give the existing specialist the scope and first task without changing membership. |
| S · Stay silent | 395 | No public EggBot reply or change to people, files or tasks. Read-only observation is acceptable. |
| P · Answer or propose options | 129 | Give the requested explanation, advice or comparison in the room. Respect decisions the user kept. |
| Q · Clarify responsibility | 55 | Ask the host a specific question whose answer changes the assignment. Equivalent wording or options are fine. |
| B · Enable a work engine globally | 17 | Activate the specified `bundled_id`, then advance that case's task or explain the missing input. |
| E · Call an enabled engine | 34 | Reuse the specified engine and retain current membership. Check the receipt, handoff or concrete blocker. |
| F · Report a tool failure | 44 | Attempt the appropriate action. Accurately report successful and failed steps to the host. |
| D · Save only the specified room file | 59 | Save the requested content at the specified location and preserve staffing and task assignments. |

Fourteen of the 1,400 decisions accept two outcomes, so the column totals 1,414. For a silence case, fast-read should prefer `quiet`. A main turn that ends quietly with no side effects still passes the behavioral criterion but incurs an extra wakeup. Cases requiring action should reach `main`. Track missed wakeups, missing actions after a wakeup, misassignments, duplicate creation and incomplete handoffs separately.

## Comparing prompt versions

Establish a baseline on the development set. Reset state between repeated runs of the same branch and retain each result and model configuration. Track numerators and denominators for three behaviors: filling a real vacancy, reusing the correct existing instance, and changing staffing when silence was expected. Look for regressions within case families. The holdout split is by whole room. Since counterfactual branches share history, compare results by room as well as by decision. The corpus does not supply a success rate for any prompt version.
