English | [简体中文](TENSION_SUPERVISOR_DISPATCH.zh-CN.md)

# Tension supervisor, option D — Bring only outstanding decisions to Summon

**Implemented · Based on 0.9.74 · 2027-01-02**　Keep the [global review](TENSION_SUPERVISOR_REFINEMENT.md), [independent objective check](TENSION_SUPERVISOR_USER_OBJECTIVE.md), model, budget, read-only investigation, stop and authorization controls. No new role, table, client, TaskObserver responsibility or fixed model call is needed.

**Review the room every 25 minutes and select tasks for independent direction checks.** Compare the costs of continuing and switching. Send outstanding decisions privately to the room's Summon. A handoff may cover several independent workstreams. Incorrect acceptance still needs correction even with sound staffing.

## 1. Select tasks before expanding evidence

Use [one frozen snapshot](../../../bot/src/runtime/tension-supervisor.mjs#L1911). Compute lightweight signatures for all live and final-audit tasks for scheduling and deduplication before delivery. Expand evidence only for selected tasks and batch their independent checks in one call.

| Include in the check | Insufficient on its own |
|---|---|
| First execution evidence, task goal revision, status change, acceptance or withdrawal of a stage (changes to `done_steps`), actual delivery | Heartbeats, routine tool activity, notes and outcome summaries written by the supervisor |
| Directed lead assignments, linked [user-visible messages](../../../capabilities/chatroom/message-data.mjs#L227), fresh evidence on an open deviation | Other internal handoffs still inform scheduling. Repeated citations of the same source do not trigger reinspection |
| Substantive user objective changes cover all live execution tasks. Normal final audits cover the entire task | Focused checks and ordinary questions do not reset the global clock. Stay quiet while the entire room waits for the user |

Use record IDs, task and session links, lead identity and recipients. Keep unassigned instructions in room-level handoffs for model attribution. Do not infer task ownership from timing. Objective extraction remains limited to user sources.

Store the checked message sequence, delivery time and references, and checked objective revision per task in [existing signatures](../../../bot/src/runtime/tension-supervisor.mjs#L3422). Include messages after the previous checked sequence through the frozen cutoff. Deduplicate deliveries by time and ID. Skipped, failed, stale or deferred tasks keep their positions. Start at the earliest traceable source if no position exists. Incremental windows never limit final audits.

**Distinguish two kinds of pending work.**

- If internal handoffs alone expose a new concern, scheduling supplies the task and evidence references for an independent review via the [existing trigger queue](../../../capabilities/platform/tension-supervisor.mjs#L128). Coalesce requests for the same pending evidence and avoid requeuing after success. Preserve the global clock and keep control signals out of general concerns.
- If a valid `correct` finding awaits delivery with no new facts, carry its judgment, key and evidence from the ledger into scheduling and the [unhandled correction check](../../../bot/src/runtime/tension-supervisor.mjs#L3221). Reassess independently on new evidence or revisions. Final audits remain mandatory. An ordinary `ok` cannot discharge a pending correction.

## 2. Show what happened after each handoff

Change the [scheduling snapshot](../../../bot/src/runtime/tension-supervisor.mjs#L1267) so handoffs remain visible even when the direction call is skipped. Deduplicate by source ID. Keep objectives, relevant quotes, objections and authorization limits. Carry forward the previous global decision and expectation. For completed stages show status, outcomes and evidence references by default, with full originals and history available on demand.

| Comparison | Minimal change |
|---|---|
| Stage duration, time since progress, outstanding outcomes | Write `status_changed_at` only on creation and state changes in [stage updates](../../../capabilities/platform/task-plan.mjs#L63) and [direct transitions such as resume](../../../capabilities/platform/task-lifecycle.mjs#L121). Show missing historical values as unknown. Reuse `step_outcomes` and [shouldAdvanceOutcome](../../../bot/src/runtime/tension-supervisor.mjs#L3119) without a separate supervisor timer |
| Who needs whom | Preserve `mentions`, `directed`, known acknowledgements, reply parents and question cards in [message projection](../../../bot/src/runtime/tension-supervisor-objective.mjs#L1218). Carry relevant earlier assignments and explicitly referenced sessions across windows. Acknowledgement proves only communication |
| Who actually took over | Reuse [window effort](../../../bot/src/runtime/tension-supervisor.mjs#L240), live sessions, exclusive resources and failure records. Compare starts, latest completion or interruption and subsequent resumption for each handoff. Order by actual operation time, retain live session IDs and status, and check the original session first. Other work by the same actor is insufficient. Mark missing evidence unknown |

### Keep only two temporary fields in the same scheduling call

- `allocation.alternative` describes a feasible alternative under the same permissions, resources, staffing and dependencies, including switching, rework and coordination costs. Leave empty if none.
- `allocation.uncovered_by_handoff` lists outstanding lead decisions **separately for each independent handoff**. When an interruption is established and recovery is unconfirmed, propose checking first and resuming only unfinished work. Return an empty list if nothing remains.

Drop `keep` and `choice`. Use `ledger_summary` for the benefit and opportunity cost of staying, the decision and the next expectation. Stay silent without a net gain. Elapsed time alone cannot force a switch. Combine compatible actions in one `lead_advice`. Only a matching task and problem key from a valid independent `correct` qualify for direction handling. Other suggestions follow normal dispatch checks regardless of the model's `advice_kind`.

[Before sending](../../../bot/src/runtime/tension-supervisor.mjs#L2677), recheck related handoffs and live work. Drop a resumption request if the original session has resumed. Preserve other unresolved actions. Prioritize incorrect acceptance by stating what stands, what to withdraw and the minimum verification. Use `enqueueStewardEvent` privately. The lead decides whether to act without an adoption receipt.

## 3. Close each concern once

Update [general concerns](../../../bot/src/runtime/tension-supervisor-objective.mjs#L2270) incrementally by identity. Fix kind, task, goal revision and `problem_key` when first created. Reuse that identity thereafter. Let the model decide semantic equivalence. Omission and empty lists preserve open items. Retire invalid entries on cancellation or revision.

Use `resolved_concerns` only for existing open general items with their original key and resolution evidence. [Archive](../../../bot/src/runtime/tension-supervisor.mjs#L3364) actual closures once. Ignore duplicate closures and allow reopening on counterevidence. Independent checks own direction concerns. Reconsider `advised_problems` on relevant evidence and assignment changes. Routine new messages and writes alone cannot lift suppression. New unsupported acceptance remains actionable.

## 4. Historical replays

All runs used `gpt-6.3-astra`, with later corrections and results withheld at each Beijing-time cutoff. Score the actual recommendation, beyond the top-level verdict. The per-handoff variant still uses just two temporary fields.

| Case | Result |
|---|---|
| SZZC, Jan 1 at 10:35. Round two credited synthetic replies | Progress moved from 1/10 to 2/10 at 10:20, followed by a directed assignment. Both qualify. Independent checks found the error in 3/3 runs. Sharing each finding, the four-field, single-item two-field and per-handoff two-field variants each preserved local results, withdrew credit for a real first chat and kept round three moving in 3/3 runs |
| SZZC, Dec 31. Client acknowledged the assignment | At 12:18:41, the single-item variant suggested resumption in 0/3 runs with only effort and handoff context. With the interruption record, all three variants recommended checking state before resuming in 3/3 runs each. The session resumed at 12:18:59. At 12:19:05 all three repeated the request in 0/3 runs |
| 《逆坠》, Dec 16. Modeling and gameplay capture in parallel | The lead programmer acknowledged at 19:44 but resumed only at 22:08. At 20:10, four fields and two fields with a single item each mentioned checking or resuming capture in 0/3 final suggestions. With identical per-actor records, a single item covered both in 0/3 runs and the per-handoff list in 3/3. At 22:09 it repeated the capture request in 0/3 runs while still addressing modeling capacity |
| SZZC, Jan 2. Interface decision, existing handoff and user wait | The list recommended settling the interface at 01:09 in 3/3 runs, relayed the reviewer's instructions again at 04:30 in 0/3 and repeated the user card at 08:37 in 0/3. The last was a separate snapshot with no additional wake-up |

Applying actual visibility rules to the 18 overnight snapshots still selected seven direction checks. Reusing the same direction results and prior context, four fields used **94,884**, the single-item pair **93,884**, and the per-handoff pair **94,823** tokens. Each proposed one message at the interface decision and none elsewhere. A separate 18-step run of the single-item pair carrying its own summaries used 94,671 tokens with the same single recommendation. **The list helps prevent omissions.** It used about 38.7% fewer tokens than the earlier reconstructed baseline of 154,696 with direction checks every cycle. Removing fields alone saved little.

**Check for redundant actions inside a useful message.** At 01:09, when the live entry identified the role and start time alone, the list also requested confirmation of an already resumed client session in 3/3 runs. Restoring the original session ID and running status retained the interface decision in 3/3 and reduced redundant checks to 0/3. This separate probe is excluded from the 18-cycle totals.

Paired runs controlled inputs. The list variant also explicitly allowed combining parallel suggestions. The model mislabeled some scheduling advice as direction corrections, hence the platform check. These historical snapshots include manually verified session links. No live investigation tools, production execution, delivery or adoption checks were involved. Counts cover successful calls only, excluding objective extraction, retries and extra trials. Multi-task cursors, retries, archiving and withdrawal before sending still need implementation verification. These figures cannot predict live bills or working time saved.
