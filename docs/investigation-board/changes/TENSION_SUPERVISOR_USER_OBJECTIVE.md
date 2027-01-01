English | [简体中文](TENSION_SUPERVISOR_USER_OBJECTIVE.zh-CN.md)

# How the Summon Bot tension supervisor can independently check the user's goal

**Implementation record · January 2, 2027 · Implemented**  
For formal project rooms led by Summon. Builds on [room governance](PROJECT_ROOM_GOVERNANCE.md) and [tension supervision in 0.9.73](TENSION_SUPERVISOR_REFINEMENT.md).

**Understand the user's objectives at room level, check delivery independently, then let the existing scheduler produce one private recommendation.** Reuse the objectives. Keep direction and scheduling in separate calls when a check is due.

In round two of SZZC, scripted replies verified setup, draft retention and sending. The stage covering the first live conversation already counted toward 2/10. Staffing for round three was reasonable. The supervisor should tell Summon both to keep the current assignments and to mark the first live conversation as unverified. Combining these judgments makes it easy for sound staffing to mask an unsupported claim.

## 1. The platform controls inputs and write access

| When | What the model sees | Who uses the result |
|---|---|---|
| First use or new user sources | Room user messages, questions answered, user attachments and Hub instructions directed to this room | An independent call records the user's criteria for success in the existing ledger |
| Existing global review or normal final audit | Those criteria and source quotes, credited outcomes, actual deliveries and approaches being extended | An independent call assesses direction. Preserve its finding without sending a message |
| Scheduling in the same review | The fixed finding and existing snapshot, including prior expectations, staffing, dependencies and work in flight | Only this step generates `lead_advice`, privately for the room's Summon |

### 1.1 Extract once per room and associate tasks using evidence

[Ordinary user messages can lack a task ID](../../../capabilities/chatroom/message-send.mjs#L104). The lead can split one request into several tasks. Extract once per room, allowing multiple concurrent objectives with their own sources. Associate them with tasks during comparison. Leave uncertain links unresolved and avoid applying every room objective to every task.

In the existing `supervisor.ledger`, let `user_objective` take over from [scheduler-maintained user_redlines](../../../bot/src/runtime/tension-supervisor.mjs#L1818). Rebuild from user sources on first use, preserving explicit constraints that remain in force. Keep four fields per objective.

- `end_use` describes what the user will do and how they will judge success.
- `refs` points to the user's original words for retrieval.
- `counterexample` describes one way all work could finish while the core purpose goes unmet. It creates no mandatory test, prohibited approach or requirement for additional polish.
- `limits` records explicit scope, changes and uncertainties. Existing checks govern authorization.

**Independence depends on what the first call can access.** Retrieve originals from [user history](../../../bot/src/runtime/tension-supervisor.mjs#L751) and [Hub directives](../../../capabilities/platform/tension-supervisor.mjs#L538). Follow reply links to recover questions, options and speakers. Skipping a card establishes neither permission nor refusal. Make attachment contents readable, reuse full-text storage for long sources and look beyond the last 12 cached Hub entries. Allow source-specific reads and mark gaps unknown. Exclude team tasks, progress, acceptance explanations, previous supervisory opinions and general workspace context. Regular reviews retain investigation tools.

Record the last successfully processed room user sequence and Hub source identifiers. Batch new messages with existing triggers. The model judges changes of intent. Routine questions can advance the read position without an extra direction check. Reordering steps, reopening work or changing [goal_revision](../../../capabilities/platform/task-update.mjs#L140) affects the freshness of outcomes. The lead cannot rewrite the user's objective.

### 1.2 Check direction first and generate advice once

Reuse [one snapshot cutoff](../../../bot/src/runtime/tension-supervisor.mjs#L574). Provide stage IDs, titles, status, same-revision `step_outcomes` references, original assignments and deliveries directly linked to the task in the window. Carry unresolved evidence across windows and cover the entire task at final audit. Include relevant original messages and investigate gaps on demand. Time proximity alone cannot establish ownership. There is no need to persist the previous tree, compute step-by-step differences or copy every call.

The independent check returns the actual path, how it compares with the objective, evidence references and a `verdict`. Treat a team's claim of success as an assertion. Exclude internal completion criteria, previous judgments, utilization and scheduling summaries from this call.

| Direction finding | Scheduling response |
|---|---|
| `ok` for a sound approach or reasonable partial work | Continue reviewing progress, idle resources and opportunity cost |
| `wait` for missing evidence, unclear conditions or pending authorization | Keep the issue open and allow other work. Missing evidence alone cannot establish failure |
| `correct` when a substitute receives credit or a misaligned approach is expanding | Say what to keep, which claim or investment to change and the smallest useful next check. Staffing can remain unchanged |

Scheduling reads the finding without rewriting it. If it omits an actionable correction, keep the original finding and evidence pending. A routine `ok` cannot close it. Bind advice to its task in a batch and prioritize discrepancies affecting the main deliverable. Reuse [enqueueStewardEvent](../../../capabilities/platform/tasks.mjs#L523). Summon alone decides whether to reassign, reopen or clarify. Specialists continue production and TaskObserver displays the official tree. No adoption receipt is needed.

## 2. Changes at existing integration points

| Existing mechanism | Minimal change |
|---|---|
| [25-minute global review](../../../capabilities/platform/tension-supervisor.mjs#L1385) and [normal final audit](../../../capabilities/platform/tension-supervisor.mjs#L788) | Add a periodic check only for new facts, changes to the objective or unresolved drift. Always check at final audit. Check an identical snapshot once in a batch. Kickoff may establish the objective. Focused reviews, ordinary messages and heartbeats do not each add a check or reset the global clock |
| [Pre-delivery checks](../../../bot/src/runtime/tension-supervisor.mjs#L1311) | Keep deferral on new work for staffing advice. Starting a write session alone cannot cancel a direction correction. Still check stops, new user sources, revision and relevant facts. Within the three-minute cooldown, a new unsupported completion claim counts as a change. Avoid unchanged reminders |
| [Open concerns](../../../bot/src/runtime/tension-supervisor.mjs#L1875) | Extend the existing `open_concerns` string list to associate tasks, `problem_key` and evidence. An empty list must preserve unresolved discrepancies. Recheck actual results, user changes or a withdrawn claim. Withdrawing credit can leave the capability unverified |
| [Audit acknowledgment and dormancy](../../../bot/src/runtime/tension-supervisor.mjs#L1710) | Retain the audit trigger for stale or invalid findings or pending required advice. Reuse reevaluation and backoff even for the last task, independently of `liveExecuteNow`. The marker records review coverage only. The audit still follows completion and cannot prevent an earlier announcement |
| [Budget](../../../bot/src/runtime/tension-supervisor.mjs#L1024) and [window commit](../../../bot/src/runtime/tension-supervisor.mjs#L1866) | Account for every call, including failures and cancellations. Preserve the original window start and pending trigger if the check fails so that scheduling success cannot skip the window. Existing stop and read-only query rules stand |

Concentrate changes in the runtime and platform supervisors. Reuse the model, ledger, queue and private channel. Add no permanent role, table, second task tree, client UI or blocking completion gate.

## 3. Why keep the independent check

In the January 1 historical replay of 99 calls, reading user messages and work together scored 0/3 on 《逆坠》. Extracting the core experience and a counterexample independently first scored 3/3. That replay left the scheduling question open.

On January 2, we ran 13 pairs with the same `gpt-6.3-astra` model, then repeated one divergent pair three times, for 48 new calls. Each pair shared a historical objective, quotes, task evidence up to the cutoff and scheduling materials. Later user corrections were withheld. The combined arm checked direction and scheduled in one call. The separate arm first assessed direction independently and added the finding to the same scheduling input. Both generated final advice only once.

| Observation in Beijing time | Combined | Separate |
|---|---:|---:|
| SZZC, Jan 1 at 10:35, correct credit for the first live conversation | 2/3 | 3/3 |
| Additional repeats of the same missed input, reported separately | 0/3 | 3/3 |
| 《逆坠》, Dec 16 at 18:41, redirect puzzle work and check action feedback | 3/3 | 3/3 |
| 《橘猫的一天》, Dec 25 at 20:07, move toward a continuous composite sample | 3/3 | 3/3 |
| Same sample, explicitly question the need for extra modeling | 0/3 | 0/3 |
| SZZC kickoff, partial verification and recovery with real evidence, stay quiet | 3/3 | 3/3 |
| SZZC final audit at 16:31, qualify the ten-round claim and recommend filling gaps | 1/1 | 1/1 |

Manual scoring used the final advice. For SZZC, correcting the scope of credit counted without requiring reassignment or a full rerun. In the missed case the combined arm recognized missing evidence but stayed silent because staffing was reasonable. The separate arm kept staffing and recommended correcting the claim. The original 13 pairs reported roughly 121,000 versus 206,000 total tokens, about 70% more for separate calls. This motivates limiting additional checks to the situations above.

Repeated observations of historical snapshots cannot establish overall accuracy or daily cost. The replay reconstructed 25-minute windows and lacked some historical state and rolling summaries. It did not rerun production work, send live advice or verify adoption by Summon. Multiple objectives in a room, attachment retrieval, recovery across windows and final audit delivery still require implementation verification.
