English | [简体中文](TENSION_SUPERVISOR_REFINEMENT.zh-CN.md)

# Summon Bot Tension Supervisor Refinement Plan

**Implemented · December 31, 2026 · Landed in 0.9.73** — Follows up on [PROJECT_ROOM_GOVERNANCE.md](PROJECT_ROOM_GOVERNANCE.md) (landed in 0.9.71) for formal project rooms led by Summon. All five changes below are implemented.

## Goal in One Sentence

**Every 25 minutes, compare the previous review’s expectations with stage outcomes and observed work. Identify which user goals the current allocation may delay and whether parallel work or reassignment could improve delivery.**

This keeps the existing per-room supervisor architecture, model, read-only investigation tools, 25-minute cadence, single-writer `room-tasks` ownership (Summon main), and `enqueueStewardEvent` private delivery path. All changes stay inside the two `tension-supervisor.mjs` files, adding no tables, roles, client UI, or extra fixed model turns.

| # | Change | Gap Addressed (from SZZC 0.9.71 trace) |
| --- | --- | --- |
| **1** | Independent periodic clock | Focused reviews leave the global clock intact. Other pending work or changes to the first task cannot cancel a room-wide check |
| **2** | Per-stage outcome timing (optional `step_id`) | Shipping a package in Stage 4 no longer hides Stage 2 going without progress |
| **3** | Work observed between reviews | Include work that finished between reviews and distinguish write operations, read-only reviews and gaps in observation |
| **4** | Preserve the last global decision and tailor the input to the trigger | Focused reviews leave the previous allocation decision intact. Resolved inspection details remain available on demand |
| **5** | Recheck only relevant assignments | Avoid redundant advice once work has started while letting advice on unrelated work through |

## 1. Five Concrete Gaps Confirmed in the SZZC Trace

Version 0.9.71 removed routine operation and screenshot triggers and starts each autonomous review with a fresh conversation. The SZZC record from 13:10 to 14:22 Beijing time on December 31, 2026 and the current code reveal five remaining gaps.

1. **Focused reviews can delay periodic checks.** The [clock update](../../../bot/src/runtime/tension-supervisor.mjs#L1544) lets `watch_time_due` and `scheduled_checkpoint` advance `last_periodic_check_at`. The [scheduler](../../../capabilities/platform/tension-supervisor.mjs#L1380) defers the global check when another trigger is pending and binds it to `liveExecuteTasks[0]`.
2. **Five stages share one outcome timestamp.** Both [reads](../../../bot/src/runtime/tension-supervisor.mjs#L491) and [writes](../../../bot/src/runtime/tension-supervisor.mjs#L1324) track the last outcome by `task_id`. Once Stage 4 ships a build, the record no longer shows when Stage 2 last made progress on memory.
3. **Live sessions show only the present.** The [session list](../../../bot/src/runtime/tension-supervisor.mjs#L557) misses completed operations and cannot show the full window of write activity and read-only review.
4. **A focused review can replace the last global decision.** [Ledger updates](../../../bot/src/runtime/tension-supervisor.mjs#L1562) share `ledger.summary` across review types and clear `open_concerns` when it is omitted. The [dossier](../../../bot/src/runtime/tension-supervisor.mjs#L679) also brings up to 12 resolved items back into the next review.
5. **Assignments can change before advice arrives.** [Pre-send checks](../../../bot/src/runtime/tension-supervisor.mjs#L1120) cover stop state, goal revision and new user messages but miss work already underway. In SZZC, Summon added a node engineer at 14:03. The supervisor endorsed the change at 14:05.

## 2. Five Lightweight Changes

### 1. Independent Global Periodic Clock

Check whether the review is due in [tick](../../../capabilities/platform/tension-supervisor.mjs#L1264) and advance the clock when [saving the review](../../../bot/src/runtime/tension-supervisor.mjs#L1544).

- After successfully processing `periodic_stagnation_check`, write the **snapshot capture time** to `last_periodic_check_at`. Keep `last_review_at` as the completion time. `watch_time_due`, `scheduled_checkpoint`, completion audits, kickoff, user messages and Hub queries alone leave the global clock unchanged.
- In `tick()`, deduplicate only against a queued or in-flight periodic trigger for the same room. Other autonomous triggers can share the batch. If a review is running, keep the due signal queued under the existing serial dispatch and budget rules.
- Keep `periodic_stagnation_check` room-scoped (`anchor: stagnation:<roomId>`) with **no default `task_id` / `goal_revision` binding**, so revisions to the first task never invalidate the whole room's periodic review.
- Rooms waiting solely on the user (`waiting_on: "user"`) stay quiet. Continue periodic checks while another execution goal can advance.

### 2. Per-Stage Outcome Timing (Optional `step_id`)

Extend [snapshot reads](../../../bot/src/runtime/tension-supervisor.mjs#L491) and [outcome writes](../../../bot/src/runtime/tension-supervisor.mjs#L1324) while keeping task-level records.

- Add optional `step_id` to `main_outcome_updates` and store per-stage outcomes in `ledger.step_outcomes` (keyed by `${taskId}:${stepId}`, holding `{ outcome, source, goal_revision, at }`) alongside existing `ledger.task_outcomes`.
- When a valid `step_id` belonging to that task is supplied, update that stage's outcome. When only `task_id` is supplied, update only `task_outcomes` without spreading task-level evidence onto individual stages.
- For both tasks and stages, reuse [evidence time resolution and deduplication](../../../bot/src/runtime/tension-supervisor.mjs#L1327) for `#seq`, message IDs and `delivery-results`. **Only newer, verifiable evidence advances a record within the same goal revision.** Older or undated evidence cannot replace a known outcome, source or timestamp. Show `unknown` where no reliable time exists. Rereads, reassignments and note edits do not count as outcomes.
- Attach each stage's `last_outcome` (matching current `goal_revision`, with `at`, `minutes_ago`, `source`, `outcome`) or `unknown` on `steps[]` in the snapshot. Keep existing `task_outcomes` on rollout without fabricating historical per-stage timestamps.

### 3. Window Execution Investment Summary

In [buildRoomDeltaSnapshot](../../../bot/src/runtime/tension-supervisor.mjs#L481), adapt [queryRoomRecentOperations](../../../bot/src/runtime/tension-supervisor.mjs#L191) to cover the full window without a recent-row limit.

- Capture `window_end` once at the start of `buildRoomDeltaSnapshot`. Start the window at the previous global snapshot time in `last_periodic_check_at`. On first use, fall back to `activated_at`, then to 25 minutes ago. Advance the timestamp only when the global review commits successfully so work done during analysis falls into the next window.
- Select `session-operations` linked to the room’s `platform-sessions` that overlap `[window_start, window_end)`, including completed and ongoing operations. Group by `(bot_id, task_id, access)` in `window_execution_summary`. Include the window bounds, operation count, approximate minutes in the window, latest status, `work_summary` and `session_id` references.
- Distinguish `read` from `write` and count only the portion of each operation inside the window. Absence of observed write activity does not establish inactivity. Keep task-only sessions at task level. Do not infer stages from titles or owners or convert execution time to human effort.

### 4. Preserve the Last Global Decision and Tailor One Snapshot to the Trigger

Reuse [buildRoomDeltaSnapshot](../../../bot/src/runtime/tension-supervisor.mjs#L481) and the [existing ledger](../../../bot/src/runtime/tension-supervisor.mjs#L1560). **Keep one additional summary in `ledger.last_periodic_summary`.** When a global review commits, copy its nonempty `ledger_summary` describing why to keep or change assignments, the user goal at stake and the next expected result. If omitted, retain the last available summary. It may start empty. Focused reviews and Hub queries continue using `ledger.summary` and cannot replace the global decision.

The same builder uses existing trigger types to organize the default input. User goals, explicit constraints, real blockers and open objections always remain visible.

| Trigger | Show first | Retrieve on demand |
| --- | --- | --- |
| Global periodic check | Compare the last global decision with stage outcomes, observed work and available resources. List only keys and due times for future watches | Focused summaries, implementation notes, details of future watches and routine failures |
| Focused review or completion audit | The due item’s `expected_outcome`, relevant goal, completion criteria and evidence references | Global allocation summary and execution details for other work |
| Combined batch | Show the global comparison first, followed by items due now. Use `ledger_summary` for the global decision and the existing concern and audit outputs for focused findings | Keep other material available by reference |

Remove inline `recent_resolved_concerns` from the [dossier](../../../bot/src/runtime/tension-supervisor.mjs#L679). Keep `resolved_concerns_archive_path`, `resolved_concerns_total`, the existing archive and pending writes on failure. Update `open_concerns` only when the model explicitly returns an array. Preserve the previous list when omitted.

### 5. Compare Assignments and Recheck Relevant Changes Before Sending Advice

Reuse the [existing supervisor output](../../../bot/src/runtime/tension-supervisor.mjs#L80) and [pre-send validation](../../../bot/src/runtime/tension-supervisor.mjs#L1106).

1. **Compare options.** Check actual starts and deliveries against previous expectations. Identify what the current plan delays and whether adding a specialist, running work in parallel or reassigning it is feasible. Use `verdict` to keep the plan (`ok`), wait (`wait`) or adjust (`correct`). Stay silent when the plan is sound. Send `lead_advice` only to the room’s Summon lead via [enqueueStewardEvent](../../../capabilities/platform/tasks.mjs#L523) when a change is warranted.
2. **Scope the check.** Use the snapshot’s target `task_id`, stage status and owner, relevant write sessions and current calls. Stage-specific `lead_advice` can reuse the optional `step_id`. Never borrow another trigger’s task in a multi-goal batch. A session with unclear scope provides context. Sharing a room or broad goal alone does not establish that the suggested work has started.
3. **Recheck before sending.** Keep `stop_epoch`, `goal_revision` and `liveLatestUserSeq` checks. If relevant work started or resumed, or the affected stage changed status or owner, defer stale advice and reuse [correction_recheck](../../../bot/src/runtime/tension-supervisor.mjs#L1596) to reassess. A relevant dispatch change alone can trigger a recheck without a new user message. Keep `recheck_count < 2`. Unrelated changes do not suppress advice.

## 3. Implementation Scope

Reuse `verdict` and `ledger_summary`. Skip a mandatory `allocation_review` form and avoid rejecting or retrying reviews over short or missing summaries. The platform supplies comparable facts. The model weighs the options.

Retain only the last global decision and reuse stage outcomes, operation records and one snapshot builder. There is no need to duplicate the task tree, build a custom diff engine, compute interval unions or reconstruct causality across tables. The next review checks actual starts and user outcomes without asking Summon for an acknowledgment.

## 4. Verification Scenarios

### Assess the Allocation Decision First

**Historical SZZC case.** Stop at 13:35 Beijing time on December 31, 2026. Hide all later assignments and results. The user requested parallel work where feasible (#239289) and prioritized getting the four stages running (#245279). From 13:10 to 13:35, the room recorded about 20 minutes of client write operations and 3 minutes of read-only review, with no observed node write operation. The client consent notice omitted material information (#251135), and Stage 2 already had a case of invalid assistant content re-entering memory (#245193).

**Expected judgment.** Explain why the consent fix should continue and assess starting node work in parallel. If work must wait, identify the dependency and what would release it. If evidence is incomplete, name the write conflict or protocol constraint to check. Approving screenshots alone or assuming a worker is idle based on missing writes leaves the scheduling question unanswered. Keeping the plan with sound reasons is valid. Use this case to assess effectiveness without adding a runtime rejection or retry condition.

### Mechanism Checks

| Scenario | Expected Behavior |
| --- | --- |
| A focused alarm fires before or alongside a periodic check | A focused review alone leaves the global clock and summary unchanged. A combined batch puts the global comparison first and preserves that decision. Closing the first task leaves other goals in scope |
| Stage 4 ships a package, Stage 2 has no new outcome, and older or undated evidence surfaces later | Only Stage 4 advances. Stage 2 keeps its previous record or `unknown`. Older or undated evidence cannot replace a newer known outcome |
| A review captures its snapshot at 13:35 and finishes at 13:36. An operation starts and finishes in between | The next window starts at 13:35 and includes the operation and its access mode. Count only the part of a crossing operation inside the window |
| A focused review updates `ledger.summary` after a global review and omits `open_concerns` | The next check still has `last_periodic_summary` and the open concerns. Resolved records remain retrievable. Future watches stay collapsed |
| Relevant work starts, resumes or changes hands before delivery. In a separate case only an unrelated write session starts | Defer and reassess the first suggestion. Deliver the second if still valid. Apply this distinction even when the work shares a broad goal |
