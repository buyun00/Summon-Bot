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
