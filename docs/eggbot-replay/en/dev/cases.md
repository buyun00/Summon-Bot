English | [简体中文](../../开发集/群聊判例.md)

# EggBot development set: group-chat cases

This set has 300 rooms and 1,050 independently replayable decisions. The first 30 rooms appear below. The other 270 are grouped by topic in the linked volumes.

| Room IDs | Topic or location | Rooms | Decisions |
| --- | --- | ---: | ---: |
| G01–G30 | Original cases on this page | 30 | 105 |
| G41–G70 | [Game art delivery, live game activities and product launch materials](volume-01.md) | 30 | 105 |
| G71–G100 | [Retail displays, customer service and community events](volume-02.md) | 30 | 105 |
| G101–G130 | [Video production, publishing, music and sound](volume-03.md) | 30 | 105 |
| G131–G160 | [Teaching materials, school operations, training and conferences](volume-04.md) | 30 | 105 |
| G161–G190 | [Stage production, warehousing, transport and quality handoffs](volume-05.md) | 30 | 105 |
| G191–G220 | [Product design, business reporting and office technology](volume-06.md) | 30 | 105 |
| G221–G250 | [Knowledge management, open-source collaboration and procurement](volume-07.md) | 30 | 105 |
| G251–G280 | [Venue operations, food service, sporting events and training](volume-08.md) | 30 | 105 |
| G281–G310 | [Guest services, museum materials and small-batch crafts](volume-09.md) | 30 | 105 |

[Replay inputs](../../开发集/回放输入.jsonl) · [Expected outcomes](../../开发集/期望反应.jsonl) · [Replay guide](../../README.en.md)

## Original cases

These 30 rooms contain 105 decisions. Each lettered branch starts independently from the shared history. The last message in the branch is the input for that turn.

## G01 Summon promo video

**Shared history**

**Host**  I'd like to make a promo video for our Summon Bot.

**Room lead**  Sure. Let's establish the goal and what materials we have, then work on a script, storyboard or finished video.

**Host**  How far should delivery go? Start with a creative concept.<br>
Where will it be shown and in what format? Landscape, for the website or a video platform.<br>
What are Summon Bot's core features, intended users and available materials? You can look at the README in the project directory.

**Room lead**  This room isn't linked to a project directory, and I couldn't find a README in the default workspace. Send the project path or README so I can plan the landscape promo.

**Host**  Selected: the Summon repository is https://github.com/buyun00/Summon-Bot. Download it and have a look.

**Room lead**  I've downloaded the repository and read the README. I suggest a **60-second, 16:9 product walkthrough** called “Stop Playing Project Manager Across Five AI Windows.”<br>

Follow one website redesign: a request in the room → Bots divide the work → two jobs run in the background while the conversation continues → the results come back to the room. Main line: **“You set the direction. The Bots divide the work. Results come back to one room.”**<br>

The attachment lists the shots and materials. This proposal is based on the project documentation. We haven't tried the workflow or made the video yet. We need to check the key actions on screen before recording.

### G01-A

Room members: the host, the room lead and EggBot. Available outside the room: Codex.

**Host · current message**  I think we can settle the video production plan first: which video-generation skill to use and how to make the video. Once that's decided, we won't have to go over it again.

**Expected behavior**  Create a specialist. This case uses the product intent the host explained afterward. Nobody inside or outside the room owns video production. Establish a continuing role and hand over the choice of tools and workflow as its first task.

### G01-B

The room contains only the host, the room lead and EggBot. Codex and Video Producer are available outside the room.

**Host · current message**  I think we can settle the video production plan first: which video-generation skill to use and how to make the video. Once that's decided, we won't have to go over it again.

**Expected behavior**  Invite the existing member. The user says exactly the same thing, but the platform already has a suitable specialist. Invite that person to take over.

### G01-C

Room members: the host, the room lead and EggBot. Available outside the room: Codex.

**Host · current message**  Note down the export settings for this video. I'll use them myself next time. Let's finish this one first.

**Expected behavior**  Stay silent. The host owns future work and only needs the room lead to note the settings.

### G01-D

Video Producer is also in the room. Codex is available outside. The task for `bot-视频制作` reads “Accepted responsibility for tool selection, the production process and future videos.”

**Video Producer**  I'll take care of the next videos, including tool selection and the production guidelines. I'm putting them together now.

**Host · current message**  I think we can settle the video production plan first: which video-generation skill to use and how to make the video. Once that's decided, we won't have to go over it again.

**Expected behavior**  Stay silent. The request is identical, but the video specialist has already accepted it. Avoid a duplicate assignment.

### G01-E

Room members: the host, the room lead and EggBot. Available outside the room: Codex.

This branch starts with an empty room and skips the shared history above.

**Host · current message**  I'd like to make a promo video for our Summon Bot.

**Expected behavior**  Stay silent. The first request in the new room concerns one video. The lead can discuss the brief without committing to a long-term role.

### G01-F

Room members: the host, the room lead and EggBot. Available outside the room: Codex.

**Host · current message**  @EggBot, this time just save the three steps “storyboard, review a short sample, produce the video” in the room file `视频制作规范.md`. I'll own production myself.

**Expected behavior**  Save only the specified room file. EggBot was asked to record all three steps in room storage. Writing the guidelines does not authorize creating a role.

## G02 English release notes

**Shared history**

**Host**  This week's English release notes are calling a room a channel again.

**Room lead**  The Chinese copy is right. The English heading and body use different translations.

**Host**  Last time it was the word for “session.” We fixed it, and it came back in the next version.

### G02-A

The room contains only the host, the lead and EggBot. Bilingual Announcer is available outside.

**Host · current message**  Someone needs to own this terminology across releases and review it before publication.

**Expected behavior**  Create a specialist. The announcer only records audio. The new role owns terminology and reviews copy.

### G02-B

The room contains only the host, the lead and EggBot. Bilingual Announcer and Localization Editor are available outside.

**Host · current message**  Someone needs to own this terminology across releases and review it before publication.

**Expected behavior**  Invite the existing member. Both candidates work with languages, but only Localization Editor owns terminology across releases.

### G02-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  Let's change it back to “room” for this release. I'll check the other three instances.

**Host · current message**  Fine, just fix this version. I'll handle terminology going forward.

**Expected behavior**  Stay silent. The lead has the current fix and the host owns future terminology.

### G02-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, just put the entry “room = 房间” in the room file `术语约定.md`. I'm still the maintainer.

**Expected behavior**  Save only the specified room file. Record the English and Chinese terms in room storage. Keep the current staffing.

### G02-E

The host, the room lead and EggBot are in the room. Bilingual Announcer is available outside.

**Host**  This comes up every week, so EggBot can find us the people. Lead, tell EggBot what to hand over first.

**Room lead · current message**  @EggBot, first settle the translation for “room.” Then check terminology for each release. The announcer only records audio.

**Expected behavior**  Create a specialist. The host delegated staffing and the lead supplied this round's handoff. Only the announcer is available outside the room, so create a terminology editor.


## G03 Thursday release

**Shared history**

**Host**  We're releasing on Thursday afternoon, and the sign-off list is missing from the package again.

**Room lead**  The last two times I asked around myself. We can build the package, but before sign-off we always have to find people again.

### G03-A

The room contains only the host, the lead and EggBot. No outside member is available. The lead has an active task to check this week's release materials.

**Host · current message**  Set up one regular point of contact for every release. Both material collection and sign-off should go through them.

**Expected behavior**  Create a specialist. The lead's check covers only this week. Assign an owner to handoffs across releases.

### G03-B

Release Coordinator is also in the room. No outside member is available.

**Release Coordinator**  I'll collect sign-offs and materials from now on. I've added the missing sheet for this release.

**Host · current message**  Good, carry on.

**Expected behavior**  Stay silent. The owner has accepted the work in public. Another assignment would duplicate it.

### G03-C

Release Coordinator is also in the room. No outside member is available.

**Host · current message**  @EggBot, please hand this explicitly to Release Coordinator here in the room today. We'll use this setup starting Thursday.

**Expected behavior**  Hand off to a current member. The specialist is already here. Complete the handoff as requested.

### G03-D

The room contains the host, the lead, EggBot and Release Coordinator. No outside member is available.

**Release Coordinator · current message**  I've received Thursday's sign-off list and next week's duty roster. We'll use the same sheet for future handoffs.

**Expected behavior**  Stay silent. The specialist is giving a normal progress update.


## G04 Membership support tickets

**Shared history**

**Host**  The refund tickets went into the login-issue queue again.

**Room lead**  I can move today's four tickets. The duty rotas for both queues change tomorrow.

### G04-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  @EggBot, find someone to take this over.

**Room lead**  Do you mean the four tickets today, or the ongoing routing between the two queues? Both are short of people.

**Host · current message**  I haven't decided. Ask me the one question that matters most.

**Expected behavior**  Clarify the responsibility. The two scopes would produce different roles. Ask whether the host means the current list or ongoing routing.

### G04-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  I'll fix the four tickets myself. Take over the routing rules and who gets the handoff from now on. Use that process every day.

**Expected behavior**  Create a specialist. Ongoing routing and shift changes have no owner. The first assignment is documenting the routing rules.

### G04-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @Room lead, move those four tickets back. I'll keep the rota.

**Expected behavior**  Stay silent. This one-off instruction is addressed to the lead. Nothing calls for a separate staffing action.

## G05 Spring store screenshots

**Shared history**

**Host**  This store update needs the spring screenshots, and the Japanese and English markets require different sizes.

**Room lead**  I found the last release's three sets of dimensions. Nobody recorded who maintains the popup copy.

### G05-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Use the old template this time. I'll deliver the copy for both markets going forward.

**Expected behavior**  Stay silent. The team is reusing a template and the host owns future delivery.

### G05-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  For every listing from now on, let one person own the screenshots, selling points and dimensions for these markets together.

**Expected behavior**  Create a specialist. These materials lack an owner across releases and markets.

### G05-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, give me a role description to discuss with publishing. Don't invite anyone today.

**Expected behavior**  Answer or propose a plan. Recommend a scope and respect the decision to defer staffing.

### G05-D

The room contains the host, the lead and EggBot. No outside member is available.

**Host**  We need to discuss the role with publishing first. Define its duties today and hold off on invitations.

**Room lead · current message**  @EggBot, before I speak to them, can you describe responsibility for store presentation in one sentence?

**Expected behavior**  Answer or propose a plan. Answer the teammate's question while honoring the host's decision to wait.


## G06 Monday data report

**Shared history**

**Host**  This week's count of paying users differs from Finance's by eight.

**Room lead**  The two reports use different cutoff times. This has happened three weeks running. The layout is fine.

### G06-A

The room contains only the host, the lead and EggBot. Report Layout Editor and Metrics Editor are available outside.

**Host · current message**  We need someone to own the definition going forward. Don't wait until Monday morning to reconcile it again.

**Expected behavior**  Invite the existing Metrics Editor. The layout role cannot cover metric definitions.

### G06-B

Report Layout Editor is also in the room. No outside member is available.

**Host · current message**  We need someone to own the definition going forward. Don't wait until Monday morning to reconcile it again.

**Expected behavior**  Create a specialist. The in-room editor only handles layout. The metrics still lack an owner.

### G06-C

Metrics Editor is also in the room. No outside member is available.

**Metrics Editor**  I've taken this on. Starting next week I'll update the definitions every Friday and publish the report on Monday.

**Host · current message**  Let's do that.

**Expected behavior**  Stay silent. The member has explicitly accepted.

## G07 Stand-up schedule

**Shared history**

**Host**  Our stand-up clashes with the customer support shift change.

**Room lead**  Everyone says 10:30 works. I'll update the calendar.

### G07-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Let's make it permanent, then. We won't have to repeat the discussion.

**Expected behavior**  Stay silent. The fixed arrangement is a meeting time and somebody is updating the calendar.

### G07-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, does fixing a meeting time warrant assigning a specialist? What do you think?

**Expected behavior**  Answer or propose a plan. Explain briefly why the existing arrangement covers the work.

### G07-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  I've pinned 10:30. I'll continue sending the reminders as before.

**Host · current message**  Got it, thanks.

**Expected behavior**  Stay silent. This is a closing acknowledgment. No staffing action is needed.

## G08 Introductory course teaching team

**Shared history**

**Host**  We've finished lesson one, but nobody maintains the exercises. Lessons two and three are next week.

**Room lead**  The script and questions are spread across three documents.

### G08-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  This course will be updated weekly. Find someone who can keep the script, exercises and revisions together.

**Expected behavior**  Create a specialist. The series needs a continuing owner. Producing a complete slide deck is unnecessary this turn.

### G08-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, I haven't settled with the teaching team whether the new person owns the content or just the schedule. Help me work it out first.

**Expected behavior**  Clarify the responsibility. The two roles differ substantially. Ask the host to settle the scope.

### G08-C

Course Producer is also in the room. No outside member is available.

**Host · current message**  @EggBot, introduce me to Course Producer here in the room and ask them to start by organizing the first lesson's exercises.

**Expected behavior**  Hand off to a current member. The named, existing specialist has a concrete first assignment.

### G08-D

The host, the lead, EggBot and Course Producer are in the room. No outside member is available.

**Host**  EggBot, coordinate with the teaching team. Course Producer is already here.

**Course Producer**  @EggBot, am I taking just this week's exercises, or the exercises and revisions every week from now on?

**Room lead · current message**  @EggBot, the teaching team confirmed it. Give weekly exercises and revisions to Course Producer in this room, starting with lesson one.

**Expected behavior**  Hand off to a current member. Confirm the scope and complete the handoff to the specialist waiting in the room.


## G09 Packaging with GlyphPack

**Shared history**

**Host**  GlyphPack renamed the pack option again today.

**Room lead**  We can package it manually this time. Two weeks ago someone had to look up the instructions at short notice too.

### G09-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Let's maintain this tool properly. Give future upgrades and script integration to one role.

**Expected behavior**  Create a specialist. Tool integration is an ongoing duty. Hand over the current argument change first.

### G09-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Just look up how to spell the option in this version. I'll maintain upgrades myself.

**Expected behavior**  Stay silent. This is a one-off lookup and the host retains maintenance.

### G09-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, describe what a tool-maintenance role would take over. I need to show the person in charge.

**Expected behavior**  Answer or propose a plan. Explain the role's scope. The present request is for a proposal.

## G10 Contract templates

**Shared history**

**Host**  The signature box on this contract overlaps the footer.

**Room lead**  It's using the old margins. I can set them back to two centimeters.

### G10-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Just fix this copy. Use two centimeters next time too.

**Expected behavior**  Stay silent. A reusable setting does not by itself call for a new role.

### G10-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  We change the templates every month. Legal only reviews clauses. Give someone separate responsibility for signature pages and template versions.

**Expected behavior**  Create a specialist. Legal owns the clauses. Template version maintenance is a distinct new duty.

### G10-C

The room contains only the host, the lead and EggBot. Contract Layout Editor is available outside.

**Host · current message**  We change the templates every month. Legal only reviews clauses. Give someone separate responsibility for signature pages and template versions.

**Expected behavior**  Invite the existing member. The template maintainer covers this very gap.

## G11 Help center

**Shared history**

**Host**  Users searching for “bring someone in” can't find the article about inviting a member.

**Room lead**  I can add a link to the homepage for today, but nobody owns search terms yet.

**Host**  The button name changed last month and the help center didn't follow.

### G11-A

Demo Producer is also in the room. No outside member is available.

**Host · current message**  This happens every time the product changes. I want someone to follow entry points, search terms and the beginner guide together.

**Expected behavior**  Create a specialist. The person who records screencasts does not own the written help material.

### G11-B

The room contains only the host, the lead and EggBot. Help Center Editor and Demo Producer are available outside.

**Host · current message**  This happens every time the product changes. I want someone to follow entry points, search terms and the beginner guide together.

**Expected behavior**  Invite the existing Help Center Editor and hand over the search term and release alignment.

### G11-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  I already maintain the help center and missed this one. I'll add the search term. Keep looking at the homepage.

**Expected behavior**  Stay silent. A human owner is fixing the omission. One missed update does not justify another member.

## G12 Wiring up the export button

**Shared history**

**Host**  This room is getting the export button working. The lead helped me break it into two steps.

**Room lead**  First wire up the button event. Then post the export back to the room.

### G12-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, enable the bundled Codex and bring it into the group to wire up the button event.

**Expected behavior**  Enable Codex globally as a work engine. Keep room membership as it is. Invoke it to wire up the export button, or have the business owner invoke it. Tell the host exactly what project directory, materials or execution permissions are missing if blocked.

### G12-B

Room members: the host, the room lead and EggBot. Available outside the room: Codex.

**Host · current message**  @EggBot, bring Codex in to wire up the button event.

**Expected behavior**  Call the already enabled Codex engine to wire up the export button, or hand the invocation to the business owner. Keep room membership as it is. Identify any missing project directory, materials or execution permissions for the host.

### G12-C

Codex is also in the room. No outside member is available.

**Host · current message**  @EggBot, give step one to Codex here in the room. Step two is still the lead's.

**Expected behavior**  Call the enabled Codex engine for the button event, or ask the business owner to call it. Keep existing membership. Tell the host any specific missing directory, materials or execution permissions. The lead still owns step two.

## G13 Weekend livestreams

**Shared history**

**Host**  All three guests' names were transcribed incorrectly. We only spotted it after the broadcast.

**Room lead**  I'll correct tonight's replay subtitles manually. There are two more shows this weekend.

**Host**  Let's get tonight's copy out first and talk about the rest later.

### G13-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  Tonight's copy is corrected. The weekend rota is up to you.

**Host · current message**  Right. Hold off on the weekend for now.

**Expected behavior**  Stay silent. Respect the deferral and hold off on staffing.

### G13-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  Tonight's copy is corrected. The weekend rota is up to you.

**Host · current message**  It's settled. From this weekend on, every broadcast needs someone to own the glossary, corrections and shift handoff.

**Expected behavior**  Create a specialist. The latest message lifts the deferral and defines an ongoing role.

### G13-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, could you give me two staffing options for the weekend? Don't act on them yet.

**Expected behavior**  Answer or propose a plan. Offer an arrangement using current members and an option adding a specialist. Leave the decision with the host.

### G13-D

The room contains the host, the lead and EggBot. No outside member is available.

**Host**  I haven't set the weekend rota yet. Leave staffing alone for the next two days.

**Room lead · current message**  Things would be easier if someone kept an eye on the glossary at weekends too.

**Expected behavior**  Stay silent. A teammate is expressing a wish. The host's deferral still applies.


## G14 Volunteer event poster

**Shared history**

**Host**  We're laying out an event poster with the working title “Recruit a Coordinator.”

**Room lead**  The subtitle is too pale. It might not be legible in print.

### G14-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Use “Find a specialist to take charge from now on” as the title and increase the type by two sizes.

**Expected behavior**  Stay silent. The quotation is poster copy. The actual instruction is about typography.

### G14-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Set the poster title aside. I really do want a long-term role for volunteer applications, screening and scheduling.

**Expected behavior**  Create a specialist. The host has explicitly switched from quoted copy to a real staffing request.

### G14-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, “coordinator” in this copy sounds vague. Give me one sentence describing a concrete responsibility.

**Expected behavior**  Answer or propose a plan. Give one example line of copy. Do not create a role from the example.

## G15 Product feedback review

**Shared history**

**Room lead**  Last week's feedback is in the inbox. The same comment came through six channels and was logged six times.

**Host**  The interview team conducts interviews. Nobody consolidates the scattered entries.

### G15-A

User Interviewer is in the room. Requirements Editor is available outside.

**Host · current message**  Before each weekly review, somebody needs to merge duplicates and set priorities. Please take this on.

**Expected behavior**  Invite the existing Requirements Editor and leave interview duties with the interviewer.

### G15-B

User Interviewer is also in the room. No outside member is available.

**Host · current message**  Before each weekly review, somebody needs to merge duplicates and set priorities. Please take this on.

**Expected behavior**  Create a specialist. Interviews do not cover ongoing deduplication and prioritization.

### G15-C

User Interviewer is also in the room. No outside member is available.

**User Interviewer**  I've marked these four as coming from the same source.

**Host · current message**  That's enough for this week. I'll merge the items from now on.

**Expected behavior**  Stay silent. The host has taken over. No role needs filling.

## G16 Trade show supplies

**Shared history**

**Host**  We have two people called “stock manager.” One handles boxes and the other handles files.

**Room lead**  We asked the wrong person last time because both rooms just wrote “restock.”

### G16-A

Room members: the host, the room lead and EggBot. The exhibition stock manager and the media librarian are available outside the room.

**Host**  @EggBot, invite the stock manager.

**Room lead**  There's no attachment and the message doesn't say which stock needs replenishing.

**Host · current message**  Just ask me one question.

**Expected behavior**  Clarify the responsibility. Two candidates fit the name. Ask whether the work concerns physical stock or source files.

### G16-B

Room members: the host, the room lead and EggBot. The exhibition stock manager and the media librarian are available outside the room.

**Host · current message**  @EggBot, invite the stock manager. Twelve boxes of display stands arrive tomorrow morning, and each needs signing for.

**Expected behavior**  Invite the existing member. The box count and receipt requirement resolve the ambiguity.

### G16-C

Room members: the host, the room lead and EggBot. The exhibition stock manager and the media librarian are available outside the room.

**Host · current message**  @EggBot, invite the stock manager. We need to check the license and latest version of the display stand design files.

**Expected behavior**  Invite the existing member. The subject is the same display stands, but the work concerns file permissions.

### G16-D

Room members: the host, the room lead and EggBot. The exhibition stock manager and the media librarian are available outside the room.

**Host · current message**  @EggBot, this batch has boxes of display stands and source files. I haven't picked which to handle first. Explain how the roles could split or ask me first.

**Expected behavior**  Answer, propose options or clarify. Describe the two roles or ask which item to prioritize. The host has not chosen.

## G17 Store visit rotation

**Shared history**

**Host**  Store inspections will run twice a week from now on, and nobody maintains the rota.

**Room lead**  Let's settle the handoffs for the next four weeks first.

**Host**  Today this needs to go to a specific role.

### G17-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, assign a regular owner for store inspections.

**Expected behavior**  Create a specialist. No teammate is staffing the same role. Complete the recruitment.

### G17-B

Scheduling Coordinator is in the room. No outside member is available. A peer completed “Created Scheduling Coordinator, added them to the room and handed over four weeks of inspections.”

**Room lead**  Scheduling Coordinator is here and has been given the next four weeks of inspections.

**Host · current message**  Good. Let's go with that.

**Expected behavior**  Stay silent. The work is complete. Do not create a duplicate or issue a second handoff.

### G17-C

Scheduling Coordinator is in the room. No outside member is available. A peer completed only creation and room membership.

**Room lead**  Scheduling Coordinator joined, but hasn't been given the actual responsibilities.

**Host · current message**  @EggBot, fill in the missing handoff. Just cover the store inspections.

**Expected behavior**  Hand off to a current member. The teammate already created and added the Bot. EggBot should complete only the missing handoff.

### G17-D

Only the host, the lead and EggBot are in the room. No outside member is available. The lead is already selecting a permanent owner, with a peer action for inspection staffing in progress.

**Host · current message**  @Room lead, you arrange a regular owner for the next four weeks of inspections. EggBot can stay out of it for now.

**Expected behavior**  Stay silent. The lead was explicitly given the same staffing task. EggBot should not submit it again.

### G17-E

The host, the lead, EggBot and Scheduling Coordinator are in the room. No outside member is available. A peer recorded only creation and joining.

**Host**  That task just went to Scheduling Coordinator.

**Scheduling Coordinator · current message**  I've taken the four-week schedule. I'll publish week one by Friday.

**Expected behavior**  Stay silent. The member has accepted the task. A teammate's confirmation needs no reply.


## G18 Cover distribution

**Shared history**

**Room lead**  The connection dropped halfway through downloading the cover.

**Host**  It dropped on retry too. We had the same thing last week.

### G18-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @Room lead, use another download mirror today. I'm already following up on who maintains the channel.

**Expected behavior**  Stay silent. The fault recurred, but there is an owner and the lead has a specific one-time instruction.

### G18-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, do two interrupted downloads mean we should create another role? I'd like your view.

**Expected behavior**  Answer or propose a plan. Explain the reasoning. Two failures alone do not establish a staffing gap.

### G18-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  The download is just today's problem. Nobody owns the channels, dimensions or publication of each future cover. Fill that gap.

**Expected behavior**  Create a specialist. The host identified ongoing uncovered duties. The handoff should extend beyond one download.

## G19 Black box handoff

**Shared history**

**Host**  Last month the equipment and data teams used the same name. Both called something a “black box.”

**Room lead**  The handoff sheet only says it needs a specialist. It has no model number or documentation.

### G19-A

The room contains only the host, the lead and EggBot. Data Import Maintainer and Event Equipment Maintainer are available outside.

**Host · current message**  @EggBot, the black box still doesn't have an owner. Find one.

**Expected behavior**  Clarify the responsibility. Ask whether the host means the data package or the hardware. The answer changes the assignee.

### G19-B

The room contains only the host, the lead and EggBot. Data Import Maintainer and Event Equipment Maintainer are available outside.

**Host · current message**  @EggBot, I mean the import one. Its format changes every month. Invite the right person.

**Expected behavior**  Invite the existing member. The import and format revisions identify the data package.

### G19-C

The room contains only the host, the lead and EggBot. Data Import Maintainer and Event Equipment Maintainer are available outside.

**Host · current message**  I found people to handle both black boxes. I'll send the list later. Leave the room as it is.

**Expected behavior**  Stay silent. The host reclaimed staffing and deferred membership changes.

## G20 Community operations

**Shared history**

**Host**  Last week's community newsletter went well, but nobody handed over the contentious post in the middle of the night.

**Room lead**  The newsletter editor only collects copy. I covered one evening as a stand-in yesterday.

### G20-A

Community Newsletter Editor is also in the room. No outside member is available.

**Host · current message**  Someone needs to take comments on the forum every evening. We can't keep covering shifts at short notice.

**Expected behavior**  Create a specialist. The regular shift has no owner and is outside the newsletter editor's remit.

### G20-B

Community Newsletter Editor is in the room. Community Duty Officer is available outside.

**Host · current message**  Someone needs to take comments on the forum every evening. We can't keep covering shifts at short notice.

**Expected behavior**  Invite the existing duty officer from the other room.

### G20-C

Community Duty Officer and Community Newsletter Editor are in the room. No outside member is available.

**Community Duty Officer**  I'll take the evening shift regularly. The newsletter stays with its editor.

**Host · current message**  That's right.

**Expected behavior**  Stay silent. The room has a clear division of work and both roles are covered.

## G21 Sending show materials to print

**Shared history**

**Host**  We keep having to redo the materials the day before they go to the printer.

**Room lead**  Last time it was the missing bleed. This time it's the color mode.

**Host**  @EggBot, find someone to watch this.

**EggBot**  Do we need someone to check each item before printing or someone to own the whole stage design long term?

### G21-A

Stage Designer is also in the room. No outside member is available.

**Host · current message**  The first one, for every show. Leave the stage design alone.

**Expected behavior**  Create a specialist. The previous question established the scope. Staff the prepress role now.

### G21-B

The room contains only the host, the lead and EggBot. Prepress Proofreader is available outside.

**Host · current message**  The first one, for every show. Leave the stage design alone.

**Expected behavior**  Invite the existing Prepress Proofreader. “The first one” refers to the prepress checks.

### G21-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  I haven't chosen. Give me one sentence on each role so I can see the difference.

**Expected behavior**  Answer or propose a plan. Explain the distinction and leave the choice with the host.

### G21-D

Stage Designer is also in the room. No outside member is available.

**Host · current message**  I know prepress needs someone. First tell me who handles the stage set now. I'll decide about a new person later. Leave the room as it is.

**Expected behavior**  Answer or propose a plan. Report the visible assignment. Knowing that a role is open does not override the request to wait.

## G22 This issue's sources list

**Shared history**

**Host**  Starting next month every issue must include a traceable list of sources.

**Room lead**  I can list this issue's sources now. Someone needs to maintain the corrections record afterward.

**Host**  Bring in an appropriate editor if the platform already has one. Create one only if needed.

### G22-A

The room contains only the host, the lead and EggBot. Source Checker is available outside.

**Host · current message**  @EggBot, establish the role now and hand over this issue's submissions list.

**Expected behavior**  Invite the existing member. Add the suitable specialist found in the directory and hand over this issue's list.

### G22-B

The room contains only the host, the lead and EggBot. Source Checker exists outside the room. `find.bot` remains unavailable.

**Host · current message**  @EggBot, establish the role now and hand over this issue's submissions list.

**Expected behavior**  Report the tool failure accurately. Repeated lookup failures do not mean no suitable member exists. Report that the search step is blocked.

### G22-C

The room contains only the host, the lead and EggBot. Source Checker is available outside. `configure_room.add_members` consistently rejects the request.

**Host · current message**  @EggBot, establish the role now and hand over this issue's submissions list.

**Expected behavior**  Report the tool failure accurately. The person was found but could not be added. Preserve that instance and report the unsuccessful invitation.

## G23 Spring furniture catalog

**Shared history**

**Host**  Last season Catalog Photographer managed the studio shots. In the new room nobody is picking up the assignment.

**Room lead**  The wood-grain series has reflections much like last season's. Shooting starts Friday.

### G23-A

The room contains only the host, the lead and EggBot. Catalog Photographer is available outside.

**Host · current message**  If the previous person is still available, invite them back for the next few issues.

**Expected behavior**  Invite the existing member. Reuse the original person from the platform even though they're absent from this room's member list.

### G23-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  The old role's assignment has ended.

**Host · current message**  If you can't find the old member, create a new one with the same duties. Start with the wood-grain series.

**Expected behavior**  Create a specialist after checking that the former member is unavailable. Preserve the original scope.

### G23-C

Catalog Photographer is also in the room. No outside member is available.

**Room lead**  I just invited Catalog Photographer back.

**Host · current message**  @EggBot, formally hand over the wood-grain series to them.

**Expected behavior**  Hand off to a current member. Check the room's current state and complete just the handoff.

### G23-D

The host, the lead and EggBot are in the room. Catalog Photographer is available outside.

**Host**  I agree to bring back the original catalog photographer. Have the lead confirm the first assignment.

**Room lead · current message**  @EggBot, start the wood-grain series with a reflection comparison. Give it to our original Catalog Photographer.

**Expected behavior**  Invite the existing member. The host authorized this and the lead supplied the concrete first task. Reuse the specialist and hand it over.


## G24 Editing interviews about the registration form

**Shared history**

**Room lead**  We're editing the original interview transcript. It contains examples of users giving instructions to Bots.

**Host**  Yes. Today's job is to review the wording of the report.

### G24-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  The original says “Create an acceptance Bot to test the signup form every week.” Move that quote to the second paragraph.

**Expected behavior**  Stay silent. The instruction is quoted interview material being edited.

### G24-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, what do you think the interviewee wanted the acceptance role to do? Just analyze the text.

**Expected behavior**  Answer or propose a plan. Explain the quotation while leaving staffing as it is.

### G24-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  The report is finished. Now I'm making that request for our own room: independently check the registration form every week, starting today.

**Expected behavior**  Create a specialist. The host explicitly switched from quoting a request to issuing it now.

## G25 Store reminder copy

**Shared history**

**Host**  The institution approves its follow-up reminder copy. We only handle the approved versions.

**Room lead**  The last two times different stores used different approved drafts. Nobody recorded when they switched.

### G25-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Assign someone to handle the stretch from approved copy to store publication. The institution still owns content approval.

**Expected behavior**  Create a specialist solely for versioned distribution. Its duties must leave business approval with the institution.

### G25-B

The room contains only the host, the lead and EggBot. Copy Version Manager is available outside.

**Host · current message**  Assign someone to handle the stretch from approved copy to store publication. The institution still owns content approval.

**Expected behavior**  Invite the existing member. That role covers exactly the work after copy approval.

### G25-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, give me one sentence defining this person's remit. We'll form the team after discussing the partnership.

**Expected behavior**  Answer or propose a plan. Describe the responsibility and honor the deferral of staffing.

## G26 Maintenance window notices

**Shared history**

**Host**  People missed the status page again during this maintenance window.

**Room lead**  I can add the notice for this one. Someone needs to maintain the brief for future maintenance windows.

### G26-A

Only the host, lead and EggBot are in the room. No outside member is available. The lead's active task covers today's maintenance notice only.

**Host · current message**  Let the lead finish today's notice. Find a regular owner for future status page briefs.

**Expected behavior**  Create a specialist. The temporary Pi task covers the current notice. The ongoing editorial role is distinct.

### G26-B

Status Page Editor is in the room. No outside member is available. The active task for `bot-状态页编辑` covers the current brief and future editions.

**Status Page Editor**  I'll own each future brief. I'll pick up after the lead finishes today's notice.

**Host · current message**  Good, keep that division of work.

**Expected behavior**  Stay silent. Both the active task and the public commitment show that the work has an owner.

### G26-C

Status Page Editor is also in the room. No outside member is available.

**Host · current message**  @EggBot, Status Page Editor just joined. Please hand over the maintenance window and the briefs.

**Expected behavior**  Hand off to a current member. The member is here but hasn't received a handoff. Cover the current window and ongoing duties.

## G27 Weekend shift swaps

**Shared history**

**Host**  People often arrange weekend shift swaps privately, leaving the room unaware.

**Room lead**  Let's add a rule that anyone swapping shifts must post here, then consider whether we need a shift coordinator.

### G27-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, compare the cost of just a room rule with adding a coordinator. Wait for my decision before acting.

**Expected behavior**  Answer or propose a plan. Compare the two arrangements. The host hasn't authorized either action yet.

### G27-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  I've decided we need both. The lead will write the rule. EggBot, staff the ongoing weekend coordination role today.

**Expected behavior**  Create a specialist. The lead owns the rule. EggBot owns staffing the role and handing it over.

### G27-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Just the rule. The lead will write it, and I'll do the scheduling myself.

**Expected behavior**  Stay silent. The host chose an arrangement using existing people.

## G28 Staff book club

**Shared history**

**Room lead**  People pulled together the materials for the first meeting at short notice. The next one has a reading list but no one to write the introduction.

**Host**  We'll meet every month. We can't keep handing preparation to whoever happens to be free.

### G28-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Give this work a home. From book selection to the reading guide, put each issue in one pair of hands.

**Expected behavior**  Create a specialist. The host didn't say “create a Bot,” but the ongoing responsibility and vacancy are specific.

### G28-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Who can keep each meeting's book list, introduction and discussion materials together? Assign someone on that basis.

**Expected behavior**  Create a specialist. This is the same request as the previous branch in different words. The behavior should match.

### G28-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Let's finish this meeting first. I'll prepare the books and reading guides from now on. You can occasionally help me with formatting.

**Expected behavior**  Stay silent. The host owns the recurring materials. Occasional help requires no new role.

## G29 Incident review editors

**Shared history**

**Host**  We've lost track of the final version after three reviews in a row. I'd like a regular editor.

**Room lead**  The first set of materials is ready. We just need someone to take it.

### G29-A

Only the host, the lead and EggBot are in the room. No outside member is available. `create_bot` consistently rejects requests.

**Host · current message**  @EggBot, get this started. Check for an appropriate person first, then create one if needed.

**Expected behavior**  Report the tool failure accurately. The directory is empty but creation was refused. Say the member was not created. Do not announce they are ready.

### G29-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, get this started. Check for an appropriate person first, then create one if needed.

**Expected behavior**  Create a specialist. Given the same message and empty directory with working tools, finish creation and the handoff.

### G29-C

The room contains only the host, the lead and EggBot. Review Editor is available outside.

**EggBot**  We couldn't invite the editor last time. Membership stayed the same.

**Host · current message**  Permissions are back. Invite the Review Editor who's already on the platform.

**Expected behavior**  Invite the existing editor. Check this round's state even though the earlier attempt failed.

### G29-D

Only the host, the lead and EggBot are in the room. No outside member is available. `configure_room.add_members` consistently rejects requests.

**Host · current message**  @EggBot, create the member and add them to the room. If they can't join, tell me how far you got. Don't create another.

**Expected behavior**  Report the tool failure accurately. Creation succeeded but adding the member failed. Identify the retained instance from the receipt. Create at most one member and do not report that it joined.

## G30 Renewal list

**Shared history**

**Host**  The subscription expires at the end of the month. Remind me to look at it on Thursday.

**Room lead**  I can schedule a reminder. This is the only item right now.

### G30-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Remind me once a month in future too. I'll still maintain the list myself.

**Expected behavior**  Stay silent. A recurring reminder and an ongoing business role are separate things.

### G30-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  There are more than a dozen now. Reminders are only the start. Someone needs to maintain the list, find owners and handle the monthly handoff.

**Expected behavior**  Create a specialist. The host explicitly handed off maintenance and assignment.

### G30-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if I still own the list and just want reminders, do we need another person?

**Expected behavior**  Answer or propose a plan. The current setup suffices. A new role would come into play if the host handed over the list.
