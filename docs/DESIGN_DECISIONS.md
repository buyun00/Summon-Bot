English | [简体中文](DESIGN_DECISIONS.zh-CN.md)

# Why Summon Bot works this way

Suppose you ask a room to “Turn the battle report into a web page.” Halfway through the job you add, “Split it by season and send the first one as soon as it’s ready.” Then you ask, “How far along is the build?”

The first message starts work, the second changes delivery requirements and the third asks for status. Routing all three to a busy worker leaves you waiting. Starting a fresh session each time makes you responsible for explaining earlier decisions. Several changes to Summon follow from this tension.

## Who owns the result and who can work in parallel?

**Give staffing to the Summon already discussing the brief.** A separate EggBot originally created roles and staffed rooms. That required a handoff just after the user had explained the goal. Summon can now use the discussion to choose a specialist while `team_management` handles directory lookup, invitations and configuration in parallel. The user explains the brief to one owner.

**Give peers independent judgment.** Central coordination has a risk. If the lead misunderstands “by season,” every worker could follow the same mistaken interpretation. Relevant specialists read independently, consult originals and raise objections. This means several members may see one event. The platform consolidates routine receipts, and members consider their responsibilities and work in progress before intervening. [Roles and objections](SUPERBOT.md)

## Why let chat move on while keeping related work together?

Changing the subject is cheaper than restarting a project. A progress question needs task state. Changing export rules requires knowing what has been edited and why. Main chat handles communication and dispatch while a work session retains engineering context. Independent jobs can run concurrently. Closely related changes usually stay with the same worker.

Continuity also means obsolete instructions can be in flight. `goal_revision` identifies a changed goal, and `stop_epoch` invalidates queued work from before a stop. A status question leaves the goal intact. When new instructions invalidate the old direction, the owner must deal with work already underway as well as the plan in chat. [How a message becomes work](ARCHITECTURE.md)

## Why use models for meaning and code for facts?

“That's enough” could accept a sample or ask someone to stop. A word list cannot establish which decision the user was responding to. A model interprets the message in context. Code checks the actor, goal, stage, revision and any revocation. The boundary remains clear even when the same confirmation card is open on two devices.

A user might say “make just one sample” and later “do the rest like this.” To let the correction take effect, Summon passes both messages to the model and work engine. Older proposal markers serve as reminders to check the latest instructions. Models should follow those instructions. Code cannot enumerate every natural-language requirement or guarantee that a model will always interpret and follow it correctly. The platform checks workspace permissions, approval card revisions and room stops and enforces privacy and resource limits. [How execution starts](ARCHITECTURE.md)

The same division applies to tools. Repeated reads can indicate a loop or a careful comparison of sources. Repetition prompts the model to reconsider its approach. [Development principles](DEVELOPMENT.md)

## How can a later job remember more and still correct earlier judgments?

Carrying every discussion into the next turn crowds out evidence. A summary alone can carry a misunderstanding all the way to delivery. The user profile and recent room summary help resume work. Project rules, experience and room documents have indexes and paths to originals. Reading a source again costs a step but gives the worker a way to challenge the summary.

**Keep attention local to each room and share knowledge across rooms.** Users organize work into rooms to track goals, progress and pending items separately. Requiring specialists to join a source room just to consult its records forces them to keep joining rooms and makes users repeat solutions they already found.

For example, one room documents how to deploy to a server. A specialist troubleshooting in another room can open the original, check the environment and version, and reuse the diagnostic steps. Tonight's release task, its owner and the approval to publish stay in the first room. Any deployment in the second room requires authority for that work. [Context, workspaces and records](ARCHITECTURE.md)

## Why separate investigation, action and interruption?

A model announcement may justify checking account access. Spending quota to rerun a report depends on the user's mandate. Interrupting the user depends on whether the result changes a decision now. Separate judgments let Summon investigate, wait for conditions, finish delegated work and combine useful updates. The cost is keeping evidence, authorization and result revisions for each step. [Attention and initiative](PROACTIVE_ASSISTANCE.md)

Two interface choices follow. Acceleration affects cost, so the system offers advice while preserving the user's speed choice. A room can leave the active list automatically, but work awaiting a response needs to stay visible. [Speed and quota](INFERENCE_SPEED.md) · [Room lifecycle](ATTENTION_SURFACE.md)

## Why add a canvas to chat?

A timeline records who changed the brief and when. Comparing a dozen outputs side by side needs a stable surface. The canvas retains comparisons, annotations and selections. Chat retains discussion and assignments. After selecting an image the user can edit the request before confirming, avoiding an accidental round of revisions. [Canvases and review](ROOM_CANVAS.md)

[Home](../README.md) · [Architecture and code](ARCHITECTURE.md) · [Runtime concurrency refactor](RUNTIME_CONCURRENCY_REFACTOR.md) · [Project room governance, supervision and progress](investigation-board/changes/PROJECT_ROOM_GOVERNANCE.md) · [Tension supervisor refinement](investigation-board/changes/TENSION_SUPERVISOR_REFINEMENT.md) · [Independent user goal review](investigation-board/changes/TENSION_SUPERVISOR_USER_OBJECTIVE.md) · [Supervisor dispatch option D](investigation-board/changes/TENSION_SUPERVISOR_DISPATCH.md) · [Production cases](REAL_WORLD_CASES.md)
