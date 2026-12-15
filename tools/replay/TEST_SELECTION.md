[简体中文](TEST_SELECTION.zh-CN.md)

# Choosing replays for a change

What would a user or downstream caller observe if this change were wrong? Find the target for that behavior in the selection index. Read its `evidence` in the coverage map and choose a case whose assertions can observe the difference. Ordinary program changes use scripted connections with zero live inference calls. [Selection index](selection-index.json) · [Business coverage](coverage.json)

## First-time setup

If this worktree's dependencies are not installed yet, use Node.js 24 and install the locked npm dependencies from the repository root.

```sh
npm ci --ignore-scripts
```

You can now generate read-only selection plans on your own machine. To execute the selected replays, use a disposable Linux runner with Docker.

## Local regression template for splitting large files

Use this workflow for behavior-preserving refactors when the user has requested testing. Enter through an existing caller, such as a request to `createApi`. A file can have several suites, and multiple callers can share one suite.

Plan the entire file first, then extract each cohesive responsibility. Keep assembly or coordination at the entry point and move rules, state and side effects to their owners. Compare the entry point, largest file, classes and longest function before and after. Check that large branches have a clear owner. Aim for at most 1,000 lines per file and roughly 80 lines or fewer per function. Explain rare exceptions. Avoid squeezing lines together, adding forwarding layers or introducing import cycles to meet a target.

1. **Analyze.** Identify callers, inputs, result fields, error codes and side effects. Locate state ownership, transaction boundaries, ordering and actions that must never occur. Check callers before moving methods out of a class.
2. **Establish the baseline.** Use Node 24 and `node:test` in `tools/contracts`. Fix time and use synthetic inputs. Use in-memory SQLite or stand-ins for external requests where needed. Exercise success, empty values, boundaries, duplicates, failures and neighboring entry points. Run against the original first. Separate test mistakes from existing behavior issues and track the latter independently.
3. **Plan.** With a passing baseline, identify the entry point to keep, the new module and dependency direction. Keep request validation, transactions and side effects with their owners. Divide work by files written, assigning each shared entry point and registry to a single owner.
4. **Extract.** Move a cohesive responsibility and narrow its dependencies. Preserve fields, client-visible ordering, errors and timing. When splitting a class, check dynamic dispatch, fields read directly by callers and services attached after startup. Give each component only the dependencies it uses. Check that new files load, inspect direct callers and look for import cycles.
5. **Regress and repair.** Reuse the same inputs, tests and assertions. Trace any difference to its first cause, fix the change responsible, and rerun the failing example and suite. Check additional boundary tests against the original too. To check a sensitive assertion, change a boundary in memory and confirm the corresponding test fails.
6. **Check the combined change.** Run the relevant suites together after parallel work and inspect shared entry points. Record results for both versions, actual fixes and gaps. Coverage describes only the selected files. Cross-process delivery, real client rendering and external services require separate verification.

From the repository root, run a single baseline, its regression with targeted coverage, or all local contract tests together. These commands need no Docker, listening port, production data or model connection.

```sh
node --test tools/contracts/gateway-webhooks.test.mjs
node --test --experimental-test-coverage --test-coverage-include="capabilities/gateway/room-webhooks.mjs" tools/contracts/gateway-webhooks.test.mjs
node --test "tools/contracts/*.test.mjs"
```

| Existing entry point | Tests under `tools/contracts/` | Observations |
| --- | --- | --- |
| Gateway `createApi` and resource routes | `gateway-*.test.mjs` | Paths and methods, permissions, idempotency keys, cards and Webhooks, storage failures and notification order |
| Task `TaskManager` and `buildWorkState` | `task-*.test.mjs` | Planning, milestone locks, pending replies, session events, recovery and watchdog thresholds |
| Model `ModelConnections` | `model-*.test.mjs` | Concurrent writes, credentials, selection and fallback, quotas, vision and automatic recommendations |
| Web startup, actions, input and rendering | `web-*.test.mjs` | Observe interactions, requests and state on a simulated page. Check the shared asset list, script loading and module dependencies |
| Model turns and Bot runtime | `bot-engine.test.mjs`, `bot-runtime*.test.mjs` | Scripted turns, view authorization, image budgets, startup recovery, delivery scheduling, receipts and stops |
| Rooms, cognition, delivery, executions and platform | Tests for `chatroom-service`, `cognition-store`, `delivery-queue`, `executions-sessions`, `attention-steps` and `platform-*` | Permissions, transaction and notification order, step claims, tool arguments, configuration, startup and shutdown |
| Platform to Bot inbox | `platform-messaging.test.mjs` | Exercise all four classes with two in-memory databases to check deduplication, permission changes before delivery and rollback on failed writes |
| Process runner and engine capabilities | `exec-runner.test.mjs`, `capability-profile.test.mjs` | Simulated process streams, input acknowledgments, quota, restarts and probe results |
| Android, iOS and desktop | `android-*.test.mjs`, `ios-*.test.mjs`, `tauri-bridge.test.mjs` | Native source constraints, bridge events and commands. Verify native builds and UI interactions separately. |

The three Android JVM suites use compiled debug classes. Install the Android SDK and JDK and cache Gradle 8.11.1 and the Android dependencies first. Run the corresponding Gradle executable from the repository root. This example uses PowerShell.

```powershell
$env:SUMMON_HUB_URL = 'https://app.invalid'
gradle --offline -p android -I "$PWD/tools/contracts/android-contracts.gradle" :app:androidScreenContracts :app:androidStoreContracts :app:androidDomainContracts
```

Only the Store suite adds the test `Context` to its JVM classpath. The iOS Node tests check source constraints. Native Swift compilation still requires Xcode. For desktop, run `cargo test --offline --lib --manifest-path desktop-tauri/src-tauri/Cargo.toml` in a local copy with Tauri build assets and cached Rust dependencies. Results apply only to the current target platform.

Use this outline for each parallel assignment.

```text
Target behavior and files assigned for editing
Entry points, callers, results and side effects to preserve
Baseline command, results and existing issues
Extraction boundary, new dependencies and shared file owner
First regression differences, fixes and retest results
Before and after line counts for the entry point, largest file, largest class and longest function, plus import cycles
Combined results and environments outside the test scope
```

The `--plan` commands below suggest end-to-end candidates only. Use a disposable Linux environment when actual replay is needed.

## Find the relevant cases

1. **Identify the change.** From the repository root, use `npm run summon:replay -- --plan --changed` to see candidate IDs for staged, unstaged and new files. For a committed feature branch use `--plan --base origin/main --head HEAD`. For a release use `--plan --from-release <previous-release-tag> --head HEAD`. These commands are read-only. For a path marked `needs-classification`, select an ID from the behavior and its actual callers.
2. **Select direct targets.** Compare the expected behavior before and after the change and pass the IDs to `--plan --targets`. Prose, links and formatting can stop at a light check. Select runtime prompts and skill documents by the responsibility they affect.
3. **Add a downstream case when its condition applies.** For a change to a field, permission, idempotency key, event order or persisted format, read `conditional_neighbors` in the plan. Add a target with `--neighbors` when its consumer depends on the change. Use `--platform` for the affected client or `--variant` for a registered scenario that distinguishes the expected outcomes.

**Example 1. File revision conflicts.** Select `10.04`. Its `file-revision` case observes a stale write returning 409, the winning revision staying readable, and the original reference resolving to historical content.

```sh
npm run summon:replay -- --plan --targets 10.04
```

**Example 2. Relay redelivery and a change to the node's idempotency key.** Select `17.06` for redelivery after a lost acknowledgement and the final message count. Add `11.03` to verify deduplication at one ingress and independent acceptance at another. A change confined to Relay acknowledgements can select `17.06` alone.

```sh
npm run summon:replay -- --plan --targets 17.06 --neighbors 11.03
```

## Historical scenarios for proactive assistance

R01–R17 from [section 8 of the proactive assistance design](../../docs/PROACTIVE_ASSISTANCE.md) are selectable directly. A scenario describes a user experience. Each target identifies an independently observable behavior. All commands below only create plans.

```sh
npm run summon:replay -- --plan --scenarios R06,R08
npm run summon:replay -- --plan --scenarios R10,R14 --platform ios
npm run summon:replay -- --plan --scenarios all
npm run summon:replay -- --plan --targets 21.01,21.02,21.05
```

Read each scenario's `name`, disqualifying condition `reject` and `targets` in `scenarios[]`. The `cases` list identifies cases with runnable commands. The `gaps` list identifies targets missing scripts, drivers, authorized configuration or devices. See `targets[].variants[]` for individual reasons. Shared commands appear once in `commands`. Plans with gaps exit 2. Readiness alone gives no verdict on the result.

| Question | Selection and evidence |
| --- | --- |
| Long tasks, short answers and ongoing records | R01–R06 cover revised instructions and handoff in Paper Frontline, original materials outside the maze summary, and silence in Above the Snowline. R04 compares approval, a progress question and silence. Separate the openGym query from daily duties. Check duplicate input and feedback sources in TeslaMate before evaluating the following day's report. |
| New model releases and independent choice | R07 and R16 distinguish answering on request (L1), personal relevance (L2), existing commitments (L3), new goal discovery (L4) and authorized delivery with evaluation (L5). Change availability, value or authority one at a time. Include an open-ended control. Stopping may be correct. |
| Idle reasoning, restart and contention | R08, R09 and R12 use 21.06 for disabled, shadow and formal reflection and rescans. Use 21.10, 21.11 and related targets for a quiet week, a commitment due in two weeks, a hundred rechecks and resource cleanup. |
| Hub summaries and visibility | R10 and R14 use 21.05 for server-side version handling. Select the actual 23.01 client for dropped typing signals, folded entries, restricted visibility and reconnection. |
| Sources, exceptions and calibration | R11, R13 and R17 use 21.02 and 21.06 for stored state. Reserve a later task for 22.06 to observe whether the next decision changes. |
| Stage gates and revocation | R15 uses 21.01 for racing approvals and 21.03 for stale continuations. Text clarification and stopping work in flight also require 21.12 and 07.07. |

For historical evaluation, provide only the original messages, authority, materials and resource state available by the cutoff. Withhold later summaries and final answers. Reset each branch independently. Scripted model replies exercise platform behavior. Evaluate genuine decisions separately with the purpose and budget specified for 22.01–22.06 and record any remaining gaps.

## Follow a changed path to its behavior

`changes.files` suggests candidate IDs. When a file has related historical scenarios, its `scenarios` list can be expanded with `--scenarios`. Use `--targets` to select the behavior under review and `--neighbors` when a downstream condition applies. Source-path hints and case sources have separate owners. [Path rules](changed.mjs) · [Case sources](scenarios.mjs) · [Targets and conditions](selection-index.json)

| Changed location | Direct candidates and when to select them |
| --- | --- |
| `cognition-store.mjs`, `cognition-resolver.mjs`, `session-work.mjs` | Select 21.02 and 21.13 for case history and cleared constraints, 21.03 for worker lookup, 21.04 and 21.06 for mandates and feedback. |
| `attention-scheduler.mjs`, `reflection-runtime.mjs`, `activation-nerves.mjs` | Select 21.05 and 23.01 for summaries and visibility, 21.06 and 21.10 for reflection and idle behavior, and 21.11 for foreground preemption. |
| `capabilities/gateway/api.mjs`, `capabilities/chatroom/service.mjs`, `capabilities/platform/tasks.mjs` | Follow dismissal to room messages (03.09) and waiting tasks (06.05). Add 18.04 for a change in prompt precedence or 18.09 for a change in activity indicators. |
| `capabilities/gateway/index.mjs`, `capabilities/platform/host-settings.mjs`, `bot/src/runtime/session-input.mjs` | Select 16.04 for gateway bootstrap, 01.03/01.04 for starting or resuming onboarding, and 07.06 for follow-up input to ongoing work. Add 19.08 for an affected install handoff or 08.06 for an affected restart. |
| `capabilities/platform/webhooks.mjs`, `capabilities/platform/delivery.mjs`, `bot/src/storage/inbox.mjs` | Use 11.01–11.04 for webhook intake and deduplication, 11.05–11.08 for wake subscriptions and overdue deliveries, and 04.01–04.03 for Bot fast-read intake. |
| `bundled-engines/<id>/guide.md` | The maintenance room reads this file. Select 01.06. Add 07.01 if launch arguments change or 07.04 if engine availability or acceptance changes. Translation-only edits receive a prose light check. |
| `procedures/relay-http.mjs`, `procedures/room-inputs.mjs` | Follow direct importers to their YAML and owning targets. The first helper reaches 17.01–17.06. The second reaches member, streamed-file, Pi, Web or Relay behaviors through the procedures that use it. |
| `cases/observer-routing.yaml`, `cases/dreamer-routing.yaml`, `procedures/background-routing.mjs` | The YAML files suggest 21.07 with 15.05 and 21.08 with 15.06 respectively. The shared procedure suggests all four. The scripted `routingCheck.case` observes purpose routing. Evaluating the model's actual alerts or summaries needs a separate live selection. |

## Designed scenarios awaiting execution

Look up the target, `variant` and `platform` together. A `recipe-defined` row needs a procedure. A `dedicated-environment` row needs the named client or environment. An `infrastructure-pending` row still needs the listed capability. These variants produce no executable command. A named case's historical result belongs to its original assertions. [Business coverage](coverage.json)

| Behavior and variant | Platform and observation |
| --- | --- |
| 16.04 · `bootstrap-build-stamp` | `web`. With a matching protocol and no update in progress, the first handshake establishes the baseline. Change the installed buildId at the same version and inspect the bootstrap value, one reload and the restored draft in its original room. |
| 03.09 / 06.05 · `awaiting-reply-dismiss`, `awaiting-reply-clear` | Exercise the dismissal endpoint and the waiting-task clear action from equivalent fresh states. Read back messages, the excluded structured card, two waiting tasks and a control room. Check counts and notification recipients. A repeat of the dedicated dismissal returns zero counts. |
| 18.04 / 18.09 · `awaiting-reply-indicator` | Select `web`, `windows-tauri`, `macos-tauri`, `ios` or `android`. Use 18.04 for open-reply, structured-card and execution-input precedence. Use 18.09 for task and composer indicators and for resumed or removed tasks after a refresh. |
| 18.01 · `inline-reply-and-task-anchor` | Select one of the same five clients. Reply to the second of two identical messages through its menu and anchor a task. Cancel each anchor independently. After sending, read back the same new message ID on both clients and match its stored anchors to `reply_to` and `task_id` in the request. Add 03.03 if server addressing changes. `address-by-id` supplies the reference directly. |
| 17.01 · `default-hub-entry` / 18.05 · `connection-storage-identity` | For 17.01 use `web`, `relay`, `ios` or `android` to capture blank-address login and registration and a custom address at a synthetic request boundary. For 18.05, `web` observes the connector address and node IDs. On `ios` / `android`, read back the original storage key, node and draft for a saved configuration and a self-hosted connection. The default origin is configured via `SUMMON_HUB_URL`. |
| 18.03 · `native-drop-reference-or-upload` | `windows-tauri` or `macos-tauri`. A native drop on the conversation produces a `workspace_file` for a file inside the workspace and an attachment for an external file. Open each from the recipient's message and use a drop on the sidebar as the draft control. |
| 19.02 · `retained-version-downloads` | `release`. Latest stays at A while successor B lacks one platform, then moves to B when all three are ready. For A at version 0.8.5 or later, check its card, three tagged manifests and each main installer. Check removal of superseded draft D. Select 19.01 if the consumer's versioned URL also changes. |
| 19.01 · `local-vs-github-build` | `web`, `windows-x64-tauri`, `macos-arm64-tauri` or `android`. Compare build number, then numeric version components. A complete tie selects local. Only an explicit Web `?local=1` query requires zero remote lookups. When a newer remote exists, correlate the normal local per-platform manifest's 404 with the native client's final URL. |
| 19.04 · `external-group-status` / `public-join-entry` | Use `ios-testflight` for the first variant. Read internal availability, external group membership and review state separately for the same build ID. Use `web` or `ios` for the second. Compare `testflightUrl` in `release.json` with the Web join link and the iOS update notice. Device installation has its own observation. |

For example, this read-only plan isolates the Windows desktop double-anchor design from other rows under the same ID. Execute a planned case only when the user explicitly requests verification.

```sh
npm run summon:replay -- --plan --targets 18.01 --platform windows-tauri --variant inline-reply-and-task-anchor
```

## Decide what to run

| Change under review | Selection |
| --- | --- |
| Program behavior, data or tool protocol | Select `scripted`. Observe real user API responses, work sessions or user-visible results. |
| Web, Relay or a specific client | Select the affected platform. Web and Relay can run as isolated components. Native clients, installation and push checks use the devices and environments listed for the target. |
| Bot or background model judgment | Select the Bot, purpose and contrasting scenarios. A live evaluation requires explicit authorization, a connection and a budget. For a routing check, select the scripted diagnostic listed for that purpose. |
| Third-party model or work engine compatibility | Use the provider, protocol or engine version and prerequisites listed for the target. Report the dependency actually exercised. |

When the user requests implementation alone, selecting the targets is sufficient. When testing is requested, execute each planned `commands[].argv` on the disposable runner. Append the entire argument list to `npm run summon:replay --`, including any platform, variant and fault flags. For the file revision example the arguments are `--case file-revision --mode scripted`. [Runner setup and results](README.md)

If planning exits with 2, check `changes.files` for paths that still need classification, then check `targets[].variants[].status` for a missing script, driver or environment. Record any new behavior lacking a target or an assertion.

Report results from the current run. Check fault controls against the plan's `expected_exit` and `expected_error`. If an ordinary business assertion fails, preserve it and record the observed result. During framework acceptance, report product deviations separately and keep repairs within the authorized scope.
