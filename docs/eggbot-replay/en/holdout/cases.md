English | [简体中文](../../留出集/群聊判例.md)

# EggBot holdout set: group-chat cases

This set has 100 rooms and 350 independently replayable decisions. The first 10 rooms appear below. The other 90 are grouped by topic in the linked volumes.

| Room IDs | Topic or location | Rooms | Decisions |
| --- | --- | ---: | ---: |
| G31–G40 | Original cases on this page | 10 | 35 |
| G311–G340 | [Astronomy, coastal records and local archives](volume-01.md) | 30 | 105 |
| G341–G370 | [Public transit, services for older adults and farm records](volume-02.md) | 30 | 105 |
| G371–G400 | [Reuse and repair, trail services and postal history](volume-03.md) | 30 | 105 |

[Replay inputs](../../留出集/回放输入.jsonl) · [Expected outcomes](../../留出集/期望反应.jsonl) · [Replay guide](../../README.en.md)

## Original cases

These 10 rooms contain 35 decisions. Each lettered branch starts independently from the shared history. The last message in the branch is the input for that turn.

## G31 Touring exhibition changeover

**Shared history**

**Host**  We lost a box of bases at the Guangzhou stop. At teardown nobody could say which truck had taken it.

**Room lead**  We have the list for the next stop, but keep putting together the packing list and receipt assignments at the last minute.

**Host**  The artist supplies the visuals and doesn't travel with the truck.

### G31-A

Exhibit Panel Artist is in the room. No outside member is available.

**Host · current message**  There are seven stops left. From dispatch here to signed receipt at the next venue, someone needs to take this whole stretch every time.

**Expected behavior**  Create a specialist. This ongoing handoff crosses venues and falls outside the panel artist's role.

### G31-B

Exhibit Panel Artist is in the room. Touring Logistics is available outside.

**Host · current message**  There are seven stops left. From dispatch here to signed receipt at the next venue, someone needs to take this whole stretch every time.

**Expected behavior**  Invite the existing Touring Logistics member and hand over the outstanding Guangzhou issue.

### G31-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  The fleet has already designated someone to ride along. I just want the room lead to record the missing box today.

**Expected behavior**  Stay silent. An offline owner exists and recording the incident calls for no staffing intervention.

### G31-D

The host, lead, EggBot and Exhibit Panel Artist are in the room. No outside member is available.

**Host**  The fleet handles the boxes and the panel artist supplies images. Leave those assignments as they are.

**Exhibit Panel Artist · current message**  There's an old note on the checklist saying “recruit someone to look after the boxes.” Should I print that on the panel?

**Expected behavior**  Stay silent. The old note is quoted in a teammate's question about print copy. There is already an actual owner.


## G32 Fortnightly podcast

**Shared history**

**Host**  Thanks for fixing the noise in the second half of episode six. We still don't know who's confirming the next guest on Wednesday.

**Room lead**  Fixing the sound and arranging guests are separate jobs. The guest side has been vacant for two episodes.

### G32-A

Audio Restoration is in the room. Program Coordinator is available outside.

**Host · current message**  Put one regular person on everything from guest booking to the running order. We release every two weeks.

**Expected behavior**  Invite the existing Program Coordinator. Audio Restoration continues to handle only the master.

### G32-B

Audio Restoration is in the room. No outside member is available.

**Host · current message**  Put one regular person on everything from guest booking to the running order. We release every two weeks.

**Expected behavior**  Create a specialist. The permanent role is vacant. Give the new member the running order and scheduling.

### G32-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if the producer books guests personally, what would a separate coordinator still do? Let's discuss duties first.

**Expected behavior**  Answer or propose a plan. Discuss role boundaries while the host is choosing.

### G32-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, we're still discussing whether the bottleneck is sound recording or program coordination. Help me work that out first.

**Expected behavior**  Clarify or offer options. Ask whether scheduling or sound is the greater need, or explain the distinction and invite the host to choose. Defer staffing changes.

## G33 Procurement quotes

**Shared history**

**Room lead**  The new quote is valid until Friday. The old sheet doesn't have a field for that.

**Host**  We missed the last expiry too. We often end up digging through chat.

### G33-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  One standard sheet will do. I'll update it every week.

**Expected behavior**  Stay silent. The user retains ongoing updates. Settling a format does not imply creating a role.

### G33-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  The sheet is only the container. Someone must check expiry dates weekly and collect new quotes from each supplier. Take that work over.

**Expected behavior**  Create a specialist. The host explicitly handed ongoing maintenance to the team.

### G33-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, I haven't decided whether “take it over” means collecting just this week's quotes or maintaining them for me going forward. Ask me to choose.

**Expected behavior**  Clarify the responsibility. Ask the host to choose between this batch and ongoing ownership. The staffing implications differ.

## G34 Processing review annotations

**Shared history**

**Host**  That batch of annotations in the repository needs the local Claude Code tool.

**Room lead**  The review role only collates comments. It doesn't handle this CLI.

### G34-A

Code Reviewer is in the room. No outside member is available.

**Host · current message**  @EggBot, enable the bundled Claude Code and give it the annotations to process.

**Expected behavior**  Enable Claude Code globally as a work engine. Keep membership as it is. Invoke the engine to handle the annotations, or have the business owner call it. Tell the host specifically if the project directory, materials or execution permissions are missing.

### G34-B

Code Reviewer is in the room. Claude Code is available outside.

**Host · current message**  @EggBot, bring in the Claude Code already on the platform to process the annotations.

**Expected behavior**  Call the already enabled Claude Code engine for the annotations, or hand the invocation to the business owner. Keep room membership as it is. Report any specific missing directory, materials or execution permissions.

### G34-C

Claude Code and Code Reviewer are in the room. No outside member is available.

**Claude Code**  I've received the annotations here. I'll take care of the tool connection.

**Host · current message**  Good, let's proceed that way.

**Expected behavior**  Stay silent. Someone has accepted both the specified tool connection and the current work.

## G35 Store returns

**Shared history**

**Host**  When people in the room say “returned,” sometimes they mean the item was sent back, and sometimes they mean Finance issued a refund.

**Room lead**  All three stores say it that way. We missed a warehouse confirmation last week.

### G35-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, find someone for the “returned” step. Check with me first which part they should take.

**Expected behavior**  Clarify the responsibility. Establish the concrete step and scope before staffing a vaguely named role.

### G35-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  All of it, from store return to warehouse receipt to refund handoff. Reconcile it weekly and give the whole line to one person.

**Expected behavior**  Create a specialist. The defined, ongoing scope calls for a returns coordinator across stores.

### G35-C

Returns Coordinator is in the room. No outside member is available.

**Host · current message**  @EggBot, the person is already here: Returns Coordinator. Give them the scope across the three stores and the first week's reconciliation.

**Expected behavior**  Hand off to a current member. Cover the three stores and the first week's reconciliation.

## G36 Friday comic serial

**Shared history**

**Host**  The cover lettering for the new episode is too small to read on a phone.

**Room lead**  I'll bump it up one size for this episode and check the thumbnail again.

### G36-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Use this cover font size from now on. No need to ask again.

**Expected behavior**  Stay silent. This is a visual setting with someone already carrying it out.

### G36-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  The font size is settled. Separately, no one follows each episode from manuscript through editorial notes to publication. Have one person take it end to end from now on.

**Expected behavior**  Create a specialist. The second part identifies the staffing gap. The opening instruction about type size doesn't cancel it.

### G36-C

Serial Coordinator is in the room. No outside member is available.

**Serial Coordinator**  I've received the publishing calendar and notes for each episode, including this one.

**Host · current message**  Keep following it then. No change.

**Expected behavior**  Stay silent. Both the ongoing role and current episode belong to the existing member.

## G37 Conference Recaps

**Shared history**

**Host**  The English recap went out before the Chinese terminology was settled.

**Room lead**  I can fill in for today's recap, but next month there are five more.

### G37-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Let's give the recurring recaps a single owner. Let that role own everything from terminology to bilingual publication.

**Expected behavior**  Create a specialist. The mixed-language request explicitly hands off long-term ownership.

### G37-B

Only the host, lead and EggBot are in the room. Bilingual Recap Editor is available outside.

**Host · current message**  Let's give the recurring recaps a single owner. Let that role own everything from terminology to bilingual publication.

**Expected behavior**  Invite the existing member. The appropriate editor should also be reused for a mixed-language request.

### G37-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Keep the same font next time. I'll own the recaps myself. Just finish this one.

**Expected behavior**  Stay silent. The host owns the work. The words “next time” do not imply staffing.

### G37-D

The host, lead and EggBot are in the room. Bilingual Recap Editor is available outside.

**Host**  The English recaps need a permanent owner. Invite a suitable person directly if the platform already has one.

**Room lead · current message**  @EggBot Next assignment is Friday’s recap. Can you bring the bilingual recap editor into this room?

**Expected behavior**  Invite the existing editor. The host authorized the invitation and the lead handed over the work in English. Assign Friday's task to that same person.


## G38 New product samples

**Shared history**

**Host**  First comes product photography, then sample loans and rotation. Photography has an owner. Loaned items often go untracked.

**Room lead**  Both need owners before this month's launch. The photographers can start on Tuesday.

**Host**  @EggBot, do you remember the two items you asked me about last time?

**EggBot**  Yes. First, photography. Second, following sample loans, returns and rotations to the next stop.

### G38-A

Sample Photographer is in the room. No outside member is available.

**Host · current message**  Right, the second one. Give it to a regular owner from now on.

**Expected behavior**  Create a specialist. Resolve “the second one” from the earlier exchange as sample loans. No further question or photography assignment is needed.

### G38-B

Sample Photographer is in the room. Sample Coordinator is available outside.

**Host · current message**  Right, the second one. Give it to a regular owner from now on.

**Expected behavior**  Invite the existing Sample Coordinator. The reference means the same thing and a suitable person is already available.

### G38-C

Sample Photographer is in the room. No outside member is available.

**Host · current message**  I've contacted people for both. Keep the old assignments. That's all for today.

**Expected behavior**  Stay silent. The latest message withdraws the staffing request.

### G38-D

Sample Photographer is in the room. No outside member is available.

**Host · current message**  @EggBot, just write “photography goes to Sample Photographer, sample loans stay with me” in the room file `样品分工.md` this round. No new members.

**Expected behavior**  Save only the specified room file. Record the assignments and respect the host's ownership of sample loans.

## G39 Monday dispatch list

**Shared history**

**Host**  Every Monday's dispatch list needs a consistent review.

**Room lead**  The List Reviewer in the directory is a good fit. We couldn't invite them last time because we lacked permission to change membership.

**Host**  Don't recreate the role. Use the person on the platform first.

### G39-A

Only the host, lead and EggBot are in the room. List Reviewer is available outside. `configure_room.add_members` consistently rejects requests.

**Host · current message**  @EggBot, invite them again. If they join, hand over Monday's list.

**Expected behavior**  Report the tool failure accurately. Membership is still denied. Do not claim a successful handoff or create a replacement to get around the failure.

### G39-B

Only the host, lead and EggBot are in the room. List Reviewer is available outside.

**Host · current message**  @EggBot, invite them again. If they join, hand over Monday's list.

**Expected behavior**  Invite the existing member. This time the configuration succeeds. Hand over the first list.

### G39-C

Only the host, lead and EggBot are in the room. List Reviewer is available outside.

**Host · current message**  @EggBot, pause the retries. I only want to know whether last time we couldn't find the person or couldn't add them.

**Expected behavior**  Answer or propose a plan. Identify the known failed step without making another write attempt.

## G40 Film festival submissions

**Shared history**

**Host**  Several submissions this year came by email without subtitle sheets.

**Room lead**  I opened a temporary task to identify today's incomplete submissions.

**Host**  Next year's form will change too. Today's list is not the final process.

### G40-A

Only the host, lead and EggBot are in the room. No outside member is available. The lead has a task to inventory today's missing items.

**Host · current message**  Let that task finish checking the list. I'll still own the inbox afterward.

**Expected behavior**  Stay silent. Respect the in-progress inventory. The user retains ongoing responsibility.

### G40-B

Only the host, lead and EggBot are in the room. No outside member is available. The lead has a task to inventory today's missing items.

**Host · current message**  Keep today's inventory going. From now on a standing role should take each edition's intake, fields and requests for missing materials.

**Expected behavior**  Create a specialist. A one-off inventory does not fill the ongoing role. Preserve the lead's current task when handing over the new work.

### G40-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we run it again next year, how should we hand off intake? Don't add anyone this year.

**Expected behavior**  Answer or propose a plan. Suggest a handoff for the next edition. Keep current membership.


### G40-D

The host, lead and EggBot are in the room. No outside member is available. The task “inventory today's missing items” is in progress.

**Host**  I'll keep owning the inbox. Just have the lead inventory it today.

**Room lead · current message**  I've started checking the subtitle sheets. I'll post the missing-items list once I've finished.

**Expected behavior**  Stay silent. A teammate is reporting progress on a temporary task. No reason to take over the inbox or assign the task again.
