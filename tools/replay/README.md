[简体中文](README.zh-CN.md)

# Summon Bot end-to-end replay

After a feature or fix, use the selection guide to find the relevant targets, platforms and cases. [Choosing replays for a change](TEST_SELECTION.md)

Use Node 24, the locked npm dependencies and Docker on a dedicated disposable Linux runner. The driver negotiates the gateway protocol, subscribes as the synthetic user and sends through the room HTTP API. It reads messages, deliveries, calls, executions and usage back through the gateway. The product model SDK streams OpenAI chat completions and its ExecRunner launches the scripted Codex bridge. The Pi case uses the built-in Pi runtime.

```sh
npm ci --ignore-scripts
npm run summon:replay -- --list
npm run summon:replay -- --check
npm run summon:replay -- --case report-lookup --mode scripted
npm run summon:replay -- --suite release
npm run summon:replay -- --suite proactive
npm run summon:replay -- --suite background
npm run summon:replay -- --suite all
npm run summon:replay -- --case report-lookup --fault missing-receipt-body
```

List and check work on a developer machine without starting services. For execution the launcher builds an image from an allowlist, then runs the driver and a separate unprivileged gateway process with fresh credentials, a temporary home, workspaces and SQLite databases. The container has a read-only image, private tmpfs and only loopback networking. The runner's scenario directory is accessible only to the driver. Stop and restart within a case reuse its own data directory. Each new case starts empty. The desktop installation and client packaging have their own workflows.

## Cases and assertions

The disposable gateway permits the declared Codex bridge in a case workspace. It records and refuses other child programs before launch. The driver verifies provider responses, public send calls, the Pi file read and the permission error against the product APIs in both modes.

| Case | Observation |
| --- | --- |
| report-lookup | Summon and an explicitly added specialist both receive and evaluate the message. Only Summon replies. One Codex dispatch marks both mounts read-only and leaves the unspecified sandbox option unset. The lead extracts the code from that call's terminal model input and sends it once in its source room. |
| report-reverse | Two distinct workspaces and call IDs reach a wait before either engine completes. The south delivery releases the north engine. A retry and a stream reconnect preserve both results. |
| report-retry | Retrying before and after completion returns the same message and user call. Exactly one engine starts. |
| engine-refusal | The bridge returns a failed outcome. The lead reports the reason from its receipt. |
| permission-denied | A real workspace file write is rejected. The driver rereads the original content and checks for unexpected sessions. |
| report-recovery | The driver kills the gateway after the terminal receipt is durable and reaches the model, before the provider replies. A new gateway processes the same receipt and delivers once. |
| pi-lookup | Pi reads a synthetic workspace file with the product read tool. Its model extracts the code from that tool result and the lead extracts it from the Pi receipt. |
| engine-input | The engine asks for a query period. The user answers through the session API. The bridge returns the result only after stdin receives the matching question, input call ID and text. |

Each YAML job defines a user action, per-member fast-read decisions, a tool or dispatch, external responses and a separate public expectation. Case inheritance merges keyed maps and replaces arrays. Steps release engines by observed state. The judge searches every case room for wrong or repeated deliveries, checks the session's author, access, originating message and call, then waits for processed deliveries and closed waits. The missing-body control removes only the matched output on the HTTP hop before the scripted provider sees it. Its expected standalone result is exit 1 and `capture_missing`.

## Proactive assistance and background work

In addition to the original eight cases, goal revisions, case retention and return digests, `release` checks single-lead restarts, archive and restore across rooms sharing a project, and specialist reuse with separate conversations. It also includes worker paging and the workspace cases below. See the [suite definitions](cases/suites.yaml). The first seven cases below form `proactive`. Reflection, observation and consolidation form `background`. Manual GitHub Actions accept either a suite or a case name in `selection`. Release runs also include the missing-receipt negative control.

The `all` suite runs each case that supports scripted mode once. CI also runs the missing-receipt negative control. This suite makes no live model calls.

| Case | Observable criterion |
| --- | --- |
| `goal-revisions` | Equivalent updates preserve the stage lock. A scope change rotates it. Old and unversioned submissions and ordinary resume fail, and two simultaneous approvals consume one permit. |
| `case-memory` | The case retains the original user request, correction and final constraints. Delivery leaves satisfaction unknown and the neighboring room cannot see the case. |
| `worker-pages` | On open and continuation the worker checks the requested read-only sandbox setting, the order of all 18 originals, the origin and the correction text in message 6. It uses its own channel to page through message 3 and read the marker inside file 13. An explicit stale goal revision blocks continuation. |
| `mandate-lifecycle` | A draft grants no rights. Confirmation and resume reject stale versions. Revocation survives restart. |
| `return-digest` | Typing defers delivery. Two rooms produce one hub card. Sending leaves results unseen. Repeated visibility reports are idempotent and an old version cannot clear a newer result. The driver simulates client reports. |
| `reflection-cycle` | A stored user message grounds a correction. An unsupported instruction is downgraded. Disabled mode makes zero reflection calls. Shadow decisions survive restart without publication or reprocessing. Formal mode attributes snooze, dismissal, adoption and retry to two distinct ideas in one room. Each reflection needs a matching usage row. |
| `constraint-reset` | Clearing the constraints twice revises the goal once. At completion both the task and its archive should have empty constraints and retain the source request. |
| `observer-routing` | Only the intended task receives the engine progress code. The room session and usage rows identify the observer. |
| `dreamer-routing` | Past the history threshold the dreamer gets the room's historical prefix and short ID. The resulting knowledge file can be read back. |

`workspace-docs` checks ordered projects, direct copying from a read-only project, rejected writes back to the original, and indexed document retrieval after detaching projects. `write-dispatch` and `report-lookup` both check the project working directory, room directory, mount permissions and receipts. Only writable dispatches add the room directory to `extra_dirs`. Read-only dispatches must have no extra write roots.

During startup and model binding the driver answers the product's four-quadrant vision probe locally. A `fixture.vision` event gives no credit for real vision support, business conversation or paid inference. Ordinary conversations still require a matching rule. Observation, consolidation, proactive fast reads and reflection each check their request format. The default clarification response denies stage release. A positive case must supply its own evidence.

Discovery and reflection share a model connection. The replay checks the batch and evidence directory for discovery, the problem and its type for reflection, and the usage records for each purpose.

The room revision and archive, work case, constraint reset, worker paging, dreamer and reflection scripts use `controls.pauseChatBots()` before seeding history. This pauses the scenario’s chat bots so an unanswered message cannot trigger an unrelated fallback reply. Messages, tasks, engine sessions and background jobs still use the product paths.

Only a procedure declaring both `modes: [scripted]` and `drive_idle: true` can call `finalizeIdleRoom(alias)` and `scanAttention(deltaMs)`. The former passes stored messages from an idle room to the product dreamer. The latter advances the scheduler checkpoint and waits for the resulting reflections. Storage, the host clock and system timers keep their normal time. Week-long silence, due commitments and foreground preemption have separate prerequisites.

## Procedure cases

Declare `kind: procedure`, `procedure: <slug>` and `rooms` in a case YAML for workflows such as member revisions, messages or interactive cards. The isolated driver loads a fresh instance of `tools/replay/procedures/<slug>.mjs` per case. Export `async execute(run, controls)`. Use the actual `run.rooms[alias].id/roomWorkspaceId/workspaceId/path` and `run.bots.lead`. Successful JSON calls use `run.api.get(path)`, `post(path, body)` or `request(path, method, body)`. To observe an expected failure, use `controls.http(method, path, body?)` which returns status, body and a headers object. Omit the leading `/api` from paths.

Call `controls.expect(label, condition, evidence?)` at least once to record an observed business assertion. Use `controls.until(label, asyncProbe)` for event-driven readback, `controls.reconnect()` to reconnect the user stream, and `controls.restart()` to restart the gateway with its database. Use `controls.incomplete(reason)` if an external prerequisite is missing. The driver applies the same usage and process limits to each case.

Optionally export `scriptModel(run, {bot, purpose, request, signal})` to handle the actual SDK request. Return `{text}`, `tool(name, args, request)` from protocol.mjs, `{httpStatus, body}`, or `{frames: [{delta, finish_reason?, usage?}], end: 'done' | 'eof' | 'disconnect'}`. Returning undefined uses quiet per-message fast reads and scripted background replies. An unhandled conversation fails. Export `scriptEngine(run, {start, input, startCall, worker, signal})` to return an array of engine events in response to actual protocol input.

Declare a specialist with `bots: {curator: {name, public_duty, instructions}}` and set `rooms.<alias>.members: [lead, curator]` on the relevant rooms. Read the generated ID from `run.bots.curator`; select that role with `--bot curator`. Omitting members adds only Summon alongside the user. The automatic writable room workspace has its own `roomWorkspaceId`. The project mounted via `attached_workspaces` retains its `workspaceId` and write policy. A live-only case can declare `modes: [live-bot]`.

### Real Web, Hub and nodes

Declare `components: [web, hub]` or `[web]` in a procedure. Each declared component must start. Real product services run in low-privilege processes on the disposable container's loopback interfaces with synthetic credentials. `await controls.startHub()` returns `{url, invite}`. `await controls.startWeb()` returns `{url, accessToken, api, rooms, bots}`. Log in or pair over the normal Web HTTP APIs. The returned api accesses that node's gateway for business readback.

`stopWeb()` followed by `startWeb()` retains its port and node identity. Pass `{rotateToken:true}` after stopping to rotate the synthetic Web token. `startWeb({node:'peer'})` provisions a separate gateway, workspace, database and Web connector. `stopWeb('peer')` takes that node offline at the Hub. `dropNextHookAck('peer')` drops the next successful delivery acknowledgement at the outgoing WebSocket and disconnects it. The trace records the actual deliveryId and an unconsumed fault is incomplete. `startWeb({gameExports:[{id,room,title}]})` serves valid game exports from the named synthetic workspace. Nested fixture paths are supported.

## One live Bot

Provide a private JSON manifest through `SUMMON_REPLAY_CONNECTIONS`. Its top-level keys are selectable connection IDs. For example, a key named `evaluation` can contain `{"baseUrl":"https://provider.example/v1","model":"chosen-model","apiKeyEnv":"REPLAY_EVAL_KEY"}`. Supply that variable privately in the launcher environment. Use an OpenAI chat-completions compatible HTTPS endpoint and an explicit call, token and time budget.

```sh
npm run summon:replay -- --case report-lookup --mode live-bot --bot lead --purposes fast_read,conversation --connection evaluation --max-calls 8 --max-tokens 80000 --timeout 120
```

The model SDK uses the selected connection directly. A separate TCP relay carries its TLS connection to the configured provider. Unselected purposes use scripted connections. Before each provider HTTP attempt the driver checks the ledger for the Bot, purpose, connection and remaining budget. The report includes request status, usage, tool calls and public messages. A selected purpose without a successful provider response is incomplete. Token limits use reported totals, so concurrent requests can add usage after the limit is reached. Use a provider-side quota for a monetary cap. For a live lead the recovery case pauses provider traffic and restarts when the receipt is durable and the next live request appears in the ledger.

Use `--bot global` with one purpose. The observer and dreamer share the product observer binding for `task_observer` and `room_dream`. The driver isolates the unselected route by its actual actor. The `reflection` role has its own binding. Each paid request requires a unique pending ledger entry matching actor, purpose, connection, run, session and room. Missing records block live traffic. Scripted-only cases cannot be switched to live evaluation.

## Plan by changed behavior

Use `npm run summon:replay -- --plan --targets 06.03,08.03 --neighbors 08.02` for a read-only plan. Target IDs come from `selection-index.json`. Select a one-hop conditional neighbor only when the change affects its stated contract. Filter with `--platform android` or `--variant NAME`. Use `--plan --changed` for staged, unstaged and untracked files, `--plan --base REF --head CANDIDATE` for a PR, and `--plan --from-release REF --head CANDIDATE` for a release range. Both paths of a rename are considered. Paths suggest candidates. Documentation-only changes can end at the lightweight checks.

Scenario authors register variants in `coverage.json`, keyed by target ID. An executable entry includes `case` and observable `evidence`. Optional fields are `mode`, `variant`, `platform`, `subject` and `purposes`. Register manual and external prerequisites with `prerequisites` and `instructions`. The plan lists deduplicated `commands[].argv`, missing coverage and prerequisites. Producing live evaluation arguments requires an explicit mode, subject, purposes, connection and budget. Planning makes zero provider calls. A gap in a requested selection returns 2 and still lists other available entries. The launcher checks that every executed case emitted a report. A container crash before reporting returns 2.

Single-case execution checks the requested platform and registered variant. Naming a negative variant also requires its registered fault argument. The original `--case report-lookup --fault missing-receipt-body` form remains available. Results include the selection under `requested`, with observed `components`, `platform`, `variant` and `applied_fault` fields.

### Business coverage and independent runs

The 180 target IDs cover 117 program behaviors, 28 model judgments, 32 component targets and three third-party evaluations. Use `--plan --scenarios R06,R08` or `--plan --scenarios all` to expand historical scenarios. [Historical selection](TEST_SELECTION.md#historical-scenarios-for-proactive-assistance) Each variant lists its actions and observable criteria. Runnable entries include a case name. Select the IDs affected by the change to produce a read-only plan. Run its selected commands on the disposable runner only when the user explicitly requests verification. [Business coverage](coverage.json)

| `readiness` | Next step |
| --- | --- |
| `script-written` | Execute `case` and compare its observations with `evidence`. |
| `recipe-defined` | The setup and criteria are specified. The steps still need an executable fixture. |
| `infrastructure-pending` | Consult `prerequisites` for the missing driver or observation. |
| `evaluation-designed` | The contrasting inputs, Bot, purpose and scoring criteria are specified. A live evaluation requires its own connection and budget. |
| `dedicated-environment` | Run the listed steps on the specified client, device, release environment or provider. |

The table counts current target IDs. Of these, 56 have direct scripted assertions. Several targets can share a case. New entries only describe readiness. Historical outcomes apply to their cited commits. Through script commit `35150d7`, independent acceptance ran in batches. Of 44 targets with executable assertions, 43 met their criteria and 03.05 retained a product failure. Each variant's `lastRun` identifies the commit actually exercised.

| Target type | Executable assertions | Designed, awaiting script | Driver needed | Live judgment needed | Dedicated environment needed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Program behavior (117) | 45 | 60 | 12 | 0 | 0 |
| Role or background judgment (28) | 0 | 0 | 0 | 28 | 0 |
| Real component (32) | 11 | 0 | 2 | 0 | 19 |
| Third party (3) | 0 | 0 | 0 | 0 | 3 |

`lastRun` records the commit, outcome and independent run. A `behavior-failed` entry retains the failed business assertion. For example, target 03.05 received HTTP 200 when an option from a location card was submitted to a time-slot card. The pending count fell from two to one. The report preserves the original expectation and observed count. [Independent card replay](https://github.com/buyun00/Summon-Bot/actions/runs/46805247771)

Run `--case observer-routing --mode scripted` or `--case dreamer-routing --mode scripted` to check the background routes. The revised scripts map to 21.07 and 21.08. Targets 15.05 and 15.06 retain historical runs under `routingCheck.lastRun`. Real task progress and room history activate their respective scripted connections. The quality of the model's judgments requires a separate live evaluation. [Independent background runs](https://github.com/buyun00/Summon-Bot/actions/runs/46807638694)

The ordered and interleaved controls for 05.04 send each tool's full name and call ID in its opening frame, with arguments arriving in later frames. In 05.05, disconnection during the arguments suspended the original run with zero tool receipts, platform writes or files. Retrying that run from the user API produced a single completed write and a file at revision one. [Ordered and interleaved controls](https://github.com/buyun00/Summon-Bot/actions/runs/46808300411) · [Disconnection and retry](https://github.com/buyun00/Summon-Bot/actions/runs/46808910500)

## Results and CI

`metrics` separately counts vision fixtures, scripted requests before the usage baseline, engine starts and procedure assertions. The `by_purpose` breakdown counts scripted requests after setup, live HTTP permits, ledger rows and successful records. It distinguishes `pulse_glance` from `fast_read` even when they share a connection. `reported_tokens` sums reported values only and stays null if none are available. `usage_write_failures` records any usage write failures reported by the gateway. Scripted token values exercise accounting only. On failure the driver preserves the first error and collects usage when available.

Exit 0 requires a nonempty selection completing every required stage. Exit 1 indicates a business failure. Exit 2 indicates an incomplete result, invalid scenario, missing coverage or infrastructure failure. When a batch has both failures and incomplete cases it returns 1. Each case emits a JSON line with its first failed condition, last observed state, relative timeline and actual object IDs. Rerun a single case to follow its user message, provider tool call, engine call, session, receipt and public delivery.

The **End-to-end replay** Actions workflow automatically runs `selection: release` (the deterministic suite plus the negative control, with zero live model calls) when `main` receives changes to runtime code, bundled assets, replay tooling or `release.json`. It also supports manual `workflow_dispatch` selection and reusable `workflow_call` at the caller's commit. For all pushes and pull requests, **Source and docs checks** runs a separate Node job alongside source validation. It checks replay definitions and runs `tools/contracts/*.test.mjs`, including SuperBot routing, proposal authorization, temporary focus, dispatch deduplication and goal revision delivery.
