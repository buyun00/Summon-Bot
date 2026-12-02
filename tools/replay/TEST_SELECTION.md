[简体中文](TEST_SELECTION.zh-CN.md)

# Choosing replays for a change

What would a user or downstream caller observe if this change were wrong? Find the target for that behavior in the selection index. Read its `evidence` in the coverage map and choose a case whose assertions can observe the difference. Ordinary program changes use scripted connections with zero live inference calls. [Selection index](selection-index.json) · [Business coverage](coverage.json)

## First-time setup

If this worktree's dependencies are not installed yet, use Node.js 24 and install the locked npm dependencies from the repository root.

```sh
npm ci --ignore-scripts
```

You can now generate read-only selection plans on your own machine. To execute the selected replays, use a disposable Linux runner with Docker.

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

## Follow a changed path to its behavior

`changes.files` suggests candidate IDs. Use `--targets` to select the behavior under review and `--neighbors` when a downstream condition applies. Source-path hints and case sources have separate owners. [Path rules](changed.mjs) · [Case sources](scenarios.mjs) · [Targets and conditions](selection-index.json)

| Changed location | Direct candidates and when to select them |
| --- | --- |
| `capabilities/gateway/api.mjs`, `capabilities/chatroom/service.mjs`, `capabilities/platform/tasks.mjs` | Follow dismissal to room messages (03.09) and waiting tasks (06.05). Add 18.04 for a change in prompt precedence or 18.09 for a change in activity indicators. |
| `capabilities/gateway/index.mjs`, `capabilities/platform/host-settings.mjs`, `bot/src/runtime/session-input.mjs` | Select 16.04 for gateway bootstrap, 01.03/01.04 for starting or resuming onboarding, and 07.06 for follow-up input to ongoing work. Add 19.08 for an affected install handoff or 08.06 for an affected restart. |
| `capabilities/platform/webhooks.mjs`, `capabilities/platform/delivery.mjs`, `bot/src/storage/inbox.mjs` | Use 11.01–11.04 for webhook intake and deduplication, 11.05–11.08 for wake subscriptions and overdue deliveries, and 04.01–04.03 for Bot fast-read intake. |
| `bundled-engines/<id>/guide.md` | The maintenance room reads this file. Select 01.06. Add 07.01 if launch arguments change or 07.04 if engine availability or acceptance changes. Translation-only edits receive a prose light check. |
| `procedures/relay-http.mjs`, `procedures/room-inputs.mjs` | Follow direct importers to their YAML and owning targets. The first helper reaches 17.01–17.06. The second reaches member, streamed-file, Pi, Web or Relay behaviors through the procedures that use it. |
| `cases/observer-routing.yaml`, `cases/dreamer-routing.yaml`, `procedures/background-routing.mjs` | The YAML files suggest 15.05 and 15.06 respectively. The shared procedure suggests both. The scripted `routingCheck.case` observes purpose routing. Evaluating the model's actual alerts or summaries needs a separate live selection. |

## Designed scenarios awaiting execution

Look up the target, `variant` and `platform` together. A `recipe-defined` row needs a procedure. A `dedicated-environment` row needs the named client or environment. An `infrastructure-pending` row still needs the listed capability. These variants produce no executable command. A named case's historical result belongs to its original assertions. [Business coverage](coverage.json)

| Behavior and variant | Platform and observation |
| --- | --- |
| 16.04 · `bootstrap-build-stamp` | `web`. With a matching protocol and no update in progress, the first handshake establishes the baseline. Change the installed buildId at the same version and inspect the bootstrap value, one reload and the restored draft in its original room. |
| 03.09 / 06.05 · `awaiting-reply-dismiss`, `awaiting-reply-clear` | Exercise the dismissal endpoint and the waiting-task clear action from equivalent fresh states. Read back messages, the excluded structured card, two waiting tasks and a control room. Check counts and notification recipients. A repeat of the dedicated dismissal returns zero counts. |
| 18.04 / 18.09 · `awaiting-reply-indicator` | Select `web`, `windows-tauri`, `macos-tauri`, `ios` or `android`. Use 18.04 for open-reply, structured-card and execution-input precedence. Use 18.09 for task and composer indicators and for resumed or removed tasks after a refresh. |
| 18.01 · `inline-reply-and-task-anchor` | Select one of the same five clients. Reply to the second of two identical messages through its menu and anchor a task. Cancel each anchor independently. After sending, read back the same new message ID on both clients and match its stored anchors to `reply_to` and `task_id` in the request. Add 03.03 if server addressing changes. `address-by-id` supplies the reference directly. |
| 17.01 · `default-hub-entry` / 18.05 · `connection-storage-identity` | For 17.01 use `web`, `relay`, `ios` or `android` to capture blank-address login and registration and a custom address at a synthetic request boundary. For 18.05, `web` observes the connector address and node IDs. On `ios` / `android`, read back the original storage key, node and draft for a saved previous default and a self-hosted connection. The new default origin is `https://summon.jiayan.ink`. |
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
