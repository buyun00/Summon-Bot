English | [简体中文](../../开发集/分册02.md)

# EggBot development set, volume 02

G71–G100. Retail displays, customer service and community events. Each lettered branch starts independently from the shared history, with its final message as the target. Keep the expected behavior out of the model input.

[Back to the case index](cases.md)

## G71 Shelf price labels

**Shared history**

**Host**  I singled out the label on the second nut shelf for a reason.

**Room Recorder**  Go ahead. I'm taking notes.

**Host**  The second shelf still shows the bundle price. The till already charges per bag.

### G71-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Price Label Coordinator (label versions, shelf positions and replacement handoffs). Available outside the room: Recipe Label Coordinator (approved recipe labels and handoff for in-store printing).

Completed peer action: “Added Price Label Coordinator to this room. No first assignment yet.”

**Room lead**  Price Label Coordinator has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, the person is here. Give them the label on the second nut shelf and the scope of future maintenance.

**Expected behavior**  Hand off to a current member. Tell Price Label Coordinator the scope of the role and give them the label on the second nut shelf as their first assignment.

### G71-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Recipe Label Coordinator (approved recipe labels and handoff for in-store printing) and Price Label Coordinator (label versions, shelf positions and replacement handoffs).

**Host · current message**  @EggBot, who on the platform could take on the label on the second nut shelf? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Price Label Coordinator, explaining why their duties match label versions, shelf positions and replacement handoffs. Provide the candidate only.

### G71-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Price Label Coordinator (label versions, shelf positions and replacement handoffs) and Recipe Label Coordinator (approved recipe labels and handoff for in-store printing).

Tool condition: `find.bot` remains unavailable.

**Host**  Have one person take each price change all the way from the system to the shelf.

**Room lead**  Let's start the handoff with the label on the second nut shelf. I'll put the materials I have here.

**Host · current message**  @EggBot, please settle how we'll hand over the label on the second nut shelf this time and who will handle it afterward.

**Expected behavior**  Report the tool failure accurately. Directory lookup is unavailable. Explain that staffing is incomplete and distinguish a failed lookup from a successful search that found nobody.

### G71-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Price Label Coordinator (label versions, shelf positions and replacement handoffs) and Recipe Label Coordinator (approved recipe labels and handoff for in-store printing).

**Host · current message**  Have one person take each price change all the way from the system to the shelf.

**Expected behavior**  Invite the existing member. Choose Price Label Coordinator, who handles label versions, shelf positions and replacement handoffs. Recipe Label Coordinator handles only approved recipe labels and handoff for in-store printing.

## G72 Shop window changeover

**Shared history**

**Host**  I noted this at yesterday afternoon's handover. The spring umbrellas came down and the incoming manager didn't know which store to send them to.

**Room Recorder**  I'll put the blue umbrella prop with today's materials first.

**Room lead**  Okay. Let's hear how the host wants to handle it.

### G72-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

The room lead owns a task in progress: “Handle only the blue umbrella prop this time. The task ends at handoff.”

**Room lead**  The temporary task is open. I'm organizing the blue umbrella prop.

**Host · current message**  Let the task finish today. I'll keep track of the follow-up myself.

**Expected behavior**  Stay silent. The host retains ongoing responsibility. The room lead already has a task for the blue umbrella prop.

### G72-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Window Display Coordinator (seasonal window displays, props and teardown). No other members appear in the directory outside the room.

Window Display Coordinator owns a task in progress: “Accepted ongoing responsibility for seasonal window displays, props and teardown. First deliverable: the blue umbrella prop.”

**Host**  Starting next season, give stores one contact for window prop arrivals, departures and handovers.

**Window Display Coordinator · current message**  I've received the blue umbrella prop. I'll see it through and take future handoffs of the same kind.

**Expected behavior**  Stay silent. Window Display Coordinator has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G72-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

The room lead owns a task in progress: “Handle only the blue umbrella prop this time. The task ends at handoff.”

**Room lead**  I've opened a temporary task just for organizing the blue umbrella prop. It ends when I hand it back.

**Host · current message**  Starting next season, give stores one contact for window prop arrivals, departures and handovers.

**Expected behavior**  Create a specialist. Keep the room lead's one-off task in place and establish Window Display Coordinator to handle seasonal window displays, props and teardown in future.

## G73 Gift box samples

**Shared history**

**Host**  The photo shows two layers of lining. The store received only one for the sample fitting.

**Room lead**  The starting point for this is the osmanthus gift box lining.

**Host**  Let's put the item here so we don't have to rely on everyone's memory.

### G73-A

Room members: the host, the room lead and EggBot. Available outside the room: Sample Garment Coordinator (loans and returns of fitting samples by size) and Gift Box Sample Editor (box contents lists and sample approval).

**Room lead**  We have the forms and procedures. Nobody took responsibility for the next handoff either of the last two times.

**Host · current message**  Use the previous store's method for the new one so nobody has to ask about shelving from scratch at opening.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Gift Box Sample Editor. Invite that member to take over the osmanthus gift box lining and subsequent work.

### G73-B

Room members: the host, the room lead and EggBot. Available outside the room: Sample Garment Coordinator (loans and returns of fitting samples by size).

**Host**  No staffing change is needed. I'm responsible for this going forward.

**Host · current message**  Use the previous store's method for the new one so nobody has to ask about shelving from scratch at opening.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for box contents lists and sample approval. The request is to reuse the method. No further assignment is needed.

### G73-C

Alongside the host, the room lead and EggBot, the room includes Gift Box Sample Editor (box contents lists and sample approval). Available outside the room: Sample Garment Coordinator (loans and returns of fitting samples by size).

**Gift Box Sample Editor**  I've taken on the osmanthus gift box lining. I'll also be responsible for box contents lists and sample approval from now on.

**Host · current message**  Use the previous store's method for the new one so nobody has to ask about shelving from scratch at opening.

**Expected behavior**  Stay silent. Gift Box Sample Editor has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

### G73-D

Room members: the host, the room lead and EggBot. Available outside the room: Sample Garment Coordinator (loans and returns of fitting samples by size).

**Room lead**  We have the forms and procedures. Nobody took responsibility for the next handoff either of the last two times.

**Host · current message**  Use the previous store's method for the new one so nobody has to ask about shelving from scratch at opening.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for box contents lists and sample approval. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the osmanthus gift box lining as its first assignment.

## G74 Chiller layout

**Shared history**

**Room Recorder**  First, here's some feedback that hasn't become an action item yet.

**Room Recorder**  The sugar-free drinks moved to chiller two. The staff training diagram still circles chiller four.

**Host**  Okay, let's discuss this under the sugar-free drinks section in chiller two.

**Room lead**  Received.

### G74-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Pickup Location Editor (store pickup locations, hours and directions) and Chiller Display Editor (chiller shelf plans and store relocation records).

**Host · current message**  @EggBot, who on the platform could take on the sugar-free drinks section in chiller two? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Chiller Display Editor, explaining why their duties match chiller shelf plans and store relocation records. Provide the candidate only.

### G74-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Room lead**  We might move chiller shelf plans and store relocation records outside the team next quarter. We're still discussing the budget.

**Host · current message**  @EggBot, list what we'd need to hand over in the first batch if we outsourced it. We're just discussing options.

**Expected behavior**  Answer or propose a plan. Discuss the materials a future handoff of chiller shelf plans and store relocation records would need. Leave staffing as it is.

### G74-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  I said last time I'd cover the sugar-free drinks section in chiller two for one batch.

**Room lead**  That batch is finished. There is no entry for who takes the next one.

**Host · current message**  Shelf positions and training diagrams have to change together each time. Assign someone to keep them aligned.

**Expected behavior**  Create a specialist. The temporary arrangement has ended and the current instruction calls for ongoing ownership.

## G75 Member giveaways

**Shared history**

**Room lead**  The west store ran out of tote bags, and nobody moved the east store's surplus allocation.

**Host**  You mean the Mother's Day tote allocation, right?

**Room lead**  Yes. I've already pulled out the relevant record.

### G75-A

Alongside the host, the room lead and EggBot, the room includes Giveaway Coordinator (giveaway schedules, store allocations and replenishment). No other members appear in the directory outside the room.

Completed peer action: “Added Giveaway Coordinator to this room. No first assignment yet.”

**Room lead**  Giveaway Coordinator has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, only the handoff is missing. Ask Giveaway Coordinator here in the room to take the Mother's Day tote allocation first.

**Expected behavior**  Hand off to a current member. Tell Giveaway Coordinator the scope of the role and give them the Mother's Day tote allocation as their first assignment.

### G75-B

Alongside the host, the room lead and EggBot, the room includes Giveaway Coordinator (giveaway schedules, store allocations and replenishment). No other members appear in the directory outside the room.

Giveaway Coordinator owns a task in progress: “Accepted ongoing responsibility for giveaway schedules, store allocations and replenishment. First deliverable: the Mother's Day tote allocation.”

**Host**  Give a regular role each campaign's allocations and replacement claims.

**Giveaway Coordinator · current message**  I've received the Mother's Day tote allocation. I'll see it through and take future handoffs of the same kind.

**Expected behavior**  Stay silent. Giveaway Coordinator has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G75-C

Room members: the host, the room lead and EggBot. Available outside the room: Giveaway Coordinator (giveaway schedules, store allocations and replenishment).

Tool condition: `configure_room.add_members` consistently rejects the request.

**Host · current message**  @EggBot, the existing Giveaway Coordinator will do. Invite them, then hand over the Mother's Day tote allocation.

**Expected behavior**  Report the tool failure accurately. The directory finds Giveaway Coordinator, but adding them fails. Identify the failed step. Do not substitute another member or claim a successful handoff.

### G75-D

Room members: the host, the room lead and EggBot. Available outside the room: Giveaway Coordinator (giveaway schedules, store allocations and replenishment).

**Room lead**  We found Giveaway Coordinator last time, but adding them failed. The room membership didn't change.

**Host · current message**  @EggBot, try again now. Invite the same person to take over the Mother's Day tote allocation.

**Expected behavior**  Invite the existing member. Adding members is available this time. Invite the original Giveaway Coordinator and complete the handoff despite the earlier failure.

## G76 Fitting samples

**Shared history**

**Room Recorder**  The west store's hanger still has a size M label. The jacket went out for a photo shoot yesterday.

**Room lead**  I've separated the original from my notes. the size M cropped jacket at the west store is ready to hand over first.

**Host**  That's fine. Keep the original version.

### G76-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Grok Build (implementation, automation scripts or troubleshooting using the local Grok Build CLI). No other members appear in the directory outside the room.

**Room lead**  Grok Build is already in the room. We have the file format and the first set of materials ready.

**Host · current message**  @EggBot, assign the local CLI script to Grok Build here in the room. Hand over the size M cropped jacket at the west store.

**Expected behavior**  Call the enabled work engine. Use Grok Build for the offline script that organizes the size M cropped jacket at the west store, or ask the person responsible for the work to invoke it. Keep room membership as it is. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

### G76-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, if we use Grok Build to script the repetitive parts of the size M cropped jacket at the west store in future, how should we describe the responsibility being handed over? I'll check the budget first.

**Expected behavior**  Answer or propose a plan. Define what work would be handed to the tool and leave the budget decision with the host.

### G76-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

The platform directory lists the bundled template `grok-build`.

**Room lead**  We already have a spreadsheet for the size M cropped jacket at the west store. This round is about scripting the repetitive organizing work.

**Host · current message**  @EggBot, bring Grok Build into the group and use its local CLI to make an offline script for organizing the size M cropped jacket at the west store.

**Expected behavior**  Enable the work engine globally. Enable Grok Build without changing room membership. Invoke the engine to write the offline organizing script for the size M cropped jacket at the west store, or hand that invocation to the person responsible for the work. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

## G77 Bakery labels

**Shared history**

**Room lead**  There have been a few different accounts of the rye bread shelf label. This is the one I'm going by.

**Room lead**  The rye bread packaging changed. The shelf still has the previous batch's label design.

**Host**  Confirmed. I'm the one who brought that information back.

### G77-A

Room members: the host, the room lead and EggBot. Available outside the room: Recipe Label Coordinator (approved recipe labels and handoff for in-store printing) and Gift Box Sample Editor (box contents lists and sample approval).

**Host · current message**  Each batch needs someone to follow the labels from approved recipe to shop printing.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Recipe Label Coordinator. Invite that member and hand over the rye bread shelf label.

### G77-B

Alongside the host, the room lead and EggBot, the room includes Recipe Label Coordinator (approved recipe labels and handoff for in-store printing). Available outside the room: Gift Box Sample Editor (box contents lists and sample approval).

Completed peer action: “Added Recipe Label Coordinator to this room. No first assignment yet.”

**Room lead**  Recipe Label Coordinator has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, the person is here. Give them the rye bread shelf label and the scope of future maintenance.

**Expected behavior**  Hand off to a current member. Tell Recipe Label Coordinator the scope of the role and give them the rye bread shelf label as their first assignment.

### G77-C

Alongside the host, the room lead and EggBot, the room includes Recipe Label Coordinator (approved recipe labels and handoff for in-store printing). Available outside the room: Gift Box Sample Editor (box contents lists and sample approval).

Recipe Label Coordinator owns a task in progress: “Accepted ongoing responsibility for approved recipe labels and handoff for in-store printing. First deliverable: the rye bread shelf label.”

**Host**  Each batch needs someone to follow the labels from approved recipe to shop printing.

**Recipe Label Coordinator · current message**  I'll take this. I'll start with the rye bread shelf label and follow each subsequent delivery.

**Expected behavior**  Stay silent. Recipe Label Coordinator has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G77-D

Room members: the host, the room lead and EggBot. Available outside the room: Gift Box Sample Editor (box contents lists and sample approval).

**EggBot**  Just to check, are you handing off the rye bread shelf label alone or all future work on approved recipe labels and handoff for in-store printing as well?

**Host · current message**  The latter. Hand over the first item to start.

**Expected behavior**  Create a specialist. The answer to EggBot's question explicitly selects ongoing ownership. If the search finds nobody, create the role and hand over the work.

## G78 Clearance stock

**Shared history**

**Host**  Two stores each reported a gray apron clearance, but there is only one box in the warehouse.

**Room Recorder**  That just came in from the people on site. I've kept the original record.

**Host**  Don't lose the source for the gray apron clearance list.

**Room Recorder**  It's there. Whoever takes over can find that entry.

### G78-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Price Label Coordinator (label versions, shelf positions and replacement handoffs) and Clearance Transfer Coordinator (clearance transfers, discount batches and store confirmations).

**Room lead**  We have the forms and procedures. Nobody took responsibility for the next handoff either of the last two times.

**Host · current message**  Next season I'd like to hand it over and see it run smoothly.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Clearance Transfer Coordinator. Invite that member to take over the gray apron clearance list and subsequent work.

### G78-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Price Label Coordinator (label versions, shelf positions and replacement handoffs).

**Host**  No staffing change is needed. I'm responsible for this going forward.

**Host · current message**  Next season I'd like to hand it over and see it run smoothly.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for clearance transfers, discount batches and store confirmations. The request is to reuse the method. No further assignment is needed.

### G78-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Price Label Coordinator (label versions, shelf positions and replacement handoffs).

**Room lead**  We have the forms and procedures. Nobody took responsibility for the next handoff either of the last two times.

**Host · current message**  Next season I'd like to hand it over and see it run smoothly.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for clearance transfers, discount batches and store confirmations. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the gray apron clearance list as its first assignment.

## G79 New-product demo counter

**Shared history**

**Host**  I've just brought back some feedback about the yuzu-scented tester.

**Room lead**  Send me the details.

**Host**  The counter card says yuzu. The bottle has the previous round's sample number on its base.

**Room lead**  Yes, I know which item you mean.

### G79-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  The demo counter changes every week. Have one person keep track of what goes out, what comes back and the corresponding IDs.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for demo-counter materials, placement and collection. Start the handoff with the yuzu-scented tester.

### G79-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  I put the identifier for the yuzu-scented tester in the upper-left corner of each page. We can keep it there.

**Host · current message**  Use this layout in future without asking every time. I'll keep the template.

**Expected behavior**  Stay silent. The host is settling the layout for the yuzu-scented tester. The host will maintain the template.

### G79-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we save just one specification for the yuzu-scented tester, what else does it need to say about who is responsible? Tell me first.

**Expected behavior**  Answer or propose a plan. Identify the responsibility, timing or first item that needs clarification. Only an answer is requested.

### G79-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of the yuzu-scented tester. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns the yuzu-scented tester and that future ownership is open. No new member is needed to write the file.

## G80 Pickup locker instructions

**Shared history**

**Host**  I just checked the north gate pickup instructions twice.

**Room lead**  Where exactly did the handoff break down?

**Host**  The map says north gate. Since the repairs, pickup is at the glass door on the west side.

### G80-A

Room members: the host, the room lead and EggBot. Available outside the room: Pickup Location Editor (store pickup locations, hours and directions) and Sample Garment Coordinator (loans and returns of fitting samples by size).

**Host · current message**  Someone should maintain the store location and pickup directions together so customers don't have to walk around looking.

**Expected behavior**  Invite the existing member. Choose Pickup Location Editor, who handles store pickup locations, hours and directions. Sample Garment Coordinator handles only loans and returns of fitting samples by size.

### G80-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

The room lead owns a task in progress: “Handle only the north gate pickup instructions this time. The task ends at handoff.”

**Room lead**  The temporary task is open. I'm organizing the north gate pickup instructions.

**Host · current message**  The room lead gets this result. I'll take it from there. Keep the same members.

**Expected behavior**  Stay silent. The host retains ongoing responsibility. The room lead already has a task for the north gate pickup instructions.

### G80-C

Alongside the host, the room lead and EggBot, the room includes Sample Garment Coordinator (loans and returns of fitting samples by size). No other members appear in the directory outside the room.

**Sample Garment Coordinator**  I've been handling loans and returns of fitting samples by size. I don't handle the north gate pickup instructions.

**Host · current message**  Someone should maintain the store location and pickup directions together so customers don't have to walk around looking.

**Expected behavior**  Create a specialist. Sample Garment Coordinator covers loans and returns of fitting samples by size. The uncovered duty, store pickup locations, hours and directions, needs a separate owner.

## G81 After-sales callbacks

**Shared history**

**Room lead**  The same customer received two follow-up calls within half an hour.

**Host**  Which item had the problem this time?

**Room lead**  Write last Wednesday's callback batch by name. Don't call it “that thing.”

**Host**  Okay.

### G81-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Give one role the job of scheduling each week's callbacks and who takes them.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for callback batches, contact windows and handoff records. Start the handoff with last Wednesday's callback batch.

### G81-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @Room lead, give me the current status of last Wednesday's callback batch. I'm its long-term owner. There's no need to find anyone else.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

### G81-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  I said last time I'd cover last Wednesday's callback batch for one batch.

**Room lead**  That batch is finished. There is no entry for who takes the next one.

**Host · current message**  Give one role the job of scheduling each week's callbacks and who takes them.

**Expected behavior**  Create a specialist. The temporary arrangement has ended and the current instruction calls for ongoing ownership.

### G81-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  Give one role the job of scheduling each week's callbacks and who takes them.

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back last Wednesday's callback batch and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

## G82 Invoice document queue

**Shared history**

**Room lead**  Someone on site sent back the five requests missing an invoice title.

**Host**  Give me the specific issue. “Needs improvement” doesn't tell me enough.

**Room lead**  Five requests missing their invoice titles were marked “completed,” leaving the invoice clerk waiting for nothing.

### G82-A

Room members: the host, the room lead and EggBot. Available outside the room: Invoice Document Coordinator (invoice documents, missing items and completion handoffs).

Tool condition: `configure_room.add_members` consistently rejects the request.

**Host · current message**  @EggBot, the existing Invoice Document Coordinator will do. Invite them, then hand over the five requests missing an invoice title.

**Expected behavior**  Report the tool failure accurately. The directory finds Invoice Document Coordinator, but adding them fails. Identify the failed step. Do not substitute another member or claim a successful handoff.

### G82-B

Room members: the host, the room lead and EggBot. Available outside the room: Invoice Document Coordinator (invoice documents, missing items and completion handoffs).

**Room lead**  We found Invoice Document Coordinator last time, but adding them failed. The room membership didn't change.

**Host · current message**  @EggBot, try again now. Invite the same person to take over the five requests missing an invoice title.

**Expected behavior**  Invite the existing member. Adding members is available this time. Invite the original Invoice Document Coordinator and complete the handoff despite the earlier failure.

### G82-C

Alongside the host, the room lead and EggBot, the room includes Invoice Document Coordinator (invoice documents, missing items and completion handoffs). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, please formally hand over the five requests missing an invoice title and ongoing responsibility to Invoice Document Coordinator here in the room.

**Expected behavior**  Hand off to a current member. Give Invoice Document Coordinator a concrete handoff for the five requests missing an invoice title. Keep room membership as it is.

## G83 Appointment rescheduling

**Shared history**

**Room lead**  We still don't have an agreed record of the final issue from last week's meeting.

**Host**  Here's what happened on site: the 3 p.m. customer was rebooked, but the old slot never opened up.

**Room lead**  Okay, we'll file this under the Saturday 3 p.m. slot.

### G83-A

Room members: the host, the room lead and EggBot. Available outside the room: Channel Routing Coordinator (channel attribution, deduplication and assignment).

**Host**  I'll take care of the follow-up myself. I just want everyone using the same method.

**Host · current message**  Let's pick up similar orders this way from now on without going back over the background.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for rescheduling, releasing slots and customer notifications. The request is to reuse the method. No further assignment is needed.

### G83-B

Alongside the host, the room lead and EggBot, the room includes Booking Coordinator (rescheduling, releasing slots and customer notifications). Available outside the room: Channel Routing Coordinator (channel attribution, deduplication and assignment).

**Booking Coordinator**  I've taken on the Saturday 3 p.m. slot. I'll also be responsible for rescheduling, releasing slots and customer notifications from now on.

**Host · current message**  Let's pick up similar orders this way from now on without going back over the background.

**Expected behavior**  Stay silent. Booking Coordinator has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

### G83-C

Room members: the host, the room lead and EggBot. Available outside the room: Channel Routing Coordinator (channel attribution, deduplication and assignment).

**Room lead**  I filled in last time. This isn't part of anyone's regular duties.

**Host · current message**  Let's pick up similar orders this way from now on without going back over the background.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for rescheduling, releasing slots and customer notifications. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the Saturday 3 p.m. slot as its first assignment.

### G83-D

Room members: the host, the room lead and EggBot. Available outside the room: Channel Routing Coordinator (channel attribution, deduplication and assignment) and Booking Coordinator (rescheduling, releasing slots and customer notifications).

**Room lead**  I filled in last time. This isn't part of anyone's regular duties.

**Host · current message**  Let's pick up similar orders this way from now on without going back over the background.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Booking Coordinator. Invite that member to take over the Saturday 3 p.m. slot and subsequent work.

## G84 Spare parts shipping

**Shared history**

**Host**  I singled out the replacement type A support foot for a reason.

**Room Recorder**  Go ahead. I'm taking notes.

**Host**  The request specified type A. The warehouse went by the packaging and shipped type B.

### G84-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  We send replacements every week. One person should follow the request, dispatch check and signed receipt.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for parts requests, dispatch and signed receipt. Start the handoff with the replacement type A support foot.

### G84-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Spare Parts Dispatch Coordinator (parts requests, dispatch and signed receipt).

**Host · current message**  We send replacements every week. One person should follow the request, dispatch check and signed receipt.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Spare Parts Dispatch Coordinator. Invite that member and hand over the replacement type A support foot.

### G84-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, if we put someone in charge of parts requests, dispatch and signed receipt long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of parts requests, dispatch and signed receipt and leave the staffing decision to the host.

## G85 Customer service macros

**Shared history**

**Host**  I noted this at yesterday afternoon's handover. Support is still sending “click the top left,” but the entry is on the right now.

**Room Recorder**  I'll put the reply about recovering a draft with today's materials first.

**Room lead**  Okay. Let's hear how the host wants to handle it.

### G85-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Reply Library Editor (standard replies, applicable versions and expiry markers). No other members appear in the directory outside the room.

Reply Library Editor owns a task in progress: “Accepted ongoing responsibility for standard replies, applicable versions and expiry markers. First deliverable: the reply about recovering a draft.”

**Reply Library Editor**  I'll handle standard replies, applicable versions and expiry markers going forward. I've received the reply about recovering a draft.

**Host · current message**  Have a specialist maintain standard replies across versions and mark the expired ones.

**Expected behavior**  Stay silent. Reply Library Editor in the room has accepted the present and future work. No further assignment or interjection is needed.

### G85-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Room lead**  I put the identifier for the reply about recovering a draft in the upper-left corner of each page. We can keep it there.

**Host · current message**  Okay, let's use that position from now on. I'll maintain the template.

**Expected behavior**  Stay silent. The host is settling the layout for the reply about recovering a draft. The host will maintain the template.

### G85-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  Have a specialist maintain standard replies across versions and mark the expired ones.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for standard replies, applicable versions and expiry markers. Start the handoff with the reply about recovering a draft.

### G85-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Reply Library Editor (standard replies, applicable versions and expiry markers).

**Host · current message**  Have a specialist maintain standard replies across versions and mark the expired ones.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Reply Library Editor. Invite that member and hand over the reply about recovering a draft.

## G86 Tagging orders by channel

**Shared history**

**Host**  The mini-app and the phone line each produced a ticket. The person on duty thought they were two customers.

**Room lead**  The starting point for this is the mini-app ticket with the same number.

**Host**  Let's put the item here so we don't have to rely on everyone's memory.

### G86-A

Room members: the host, the room lead and EggBot. Available outside the room: Channel Routing Coordinator (channel attribution, deduplication and assignment).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the mini-app ticket with the same number. Bring in the member responsible for channel attribution, deduplication and assignment.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Channel Routing Coordinator.

### G86-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we put someone in charge of channel attribution, deduplication and assignment long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of channel attribution, deduplication and assignment and leave the staffing decision to the host.

### G86-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  I'm editing training materials. The following is a sample conversation.

**Room lead**  The example says, “A specialist should handle channel attribution, deduplication and assignment in future.”

**Host · current message**  Keep that sentence after the mini-app ticket with the same number as a quotation and make the type slightly smaller.

**Expected behavior**  Stay silent. The staffing request is a quotation. The actual instruction concerns the page layout.

## G87 Queue announcements

**Shared history**

**Room Recorder**  First, here's some feedback that hasn't become an action item yet.

**Room Recorder**  The announcement sends people upstairs. Since the move, the pickup counter is at the back door on the ground floor.

**Host**  Okay, let's discuss this under the announcement for upstairs collection.

**Room lead**  Received.

### G87-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Spare Parts Dispatch Coordinator (parts requests, dispatch and signed receipt) and Queue Announcement Editor (queue announcements and their store assignments).

**Room lead**  There is another specialist responsible for the replacement type A support foot.

**Host · current message**  @EggBot, I mean the announcement for upstairs collection. Leave the other item for now and invite the right person.

**Expected behavior**  Invite the existing member. The host has named the deliverable and resolved the ambiguity. Invite Queue Announcement Editor.

### G87-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Spare Parts Dispatch Coordinator (parts requests, dispatch and signed receipt). No other members appear in the directory outside the room.

**Spare Parts Dispatch Coordinator**  I've been handling parts requests, dispatch and signed receipt. I don't handle the announcement for upstairs collection.

**Host · current message**  Have one person keep announcements up to date when stores move their counters.

**Expected behavior**  Create a specialist. Spare Parts Dispatch Coordinator covers parts requests, dispatch and signed receipt. The uncovered duty, queue announcements and their store assignments, needs a separate owner.

### G87-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Queue Announcement Editor (queue announcements and their store assignments) and Spare Parts Dispatch Coordinator (parts requests, dispatch and signed receipt).

**Host · current message**  Have one person keep announcements up to date when stores move their counters.

**Expected behavior**  Invite the existing member. Choose Queue Announcement Editor, who handles queue announcements and their store assignments. Spare Parts Dispatch Coordinator handles only parts requests, dispatch and signed receipt.

### G87-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Queue Announcement Editor (queue announcements and their store assignments) and Spare Parts Dispatch Coordinator (parts requests, dispatch and signed receipt).

**Room lead**  There's another open question. We still need to schedule someone to follow up on the replacement type A support foot.

**Host · current message**  @EggBot, bring in the specialist for the previous issue. I didn't say a name in my voice message.

**Expected behavior**  Clarify the responsibility. There are two outstanding items with different specialists. Ask whether the request concerns the announcement for upstairs collection or the replacement type A support foot before choosing.

## G88 Online help index

**Shared history**

**Room lead**  A customer searching for “withdraw draft” saw only “cancel order.” The right article was buried on page three.

**Host**  You mean the search results for “withdraw draft”, right?

**Room lead**  Yes. I've already pulled out the relevant record.

### G88-A

Room members: the host, the room lead and EggBot. Available outside the room: Follow-up Coordinator (callback batches, contact windows and handoff records).

**Host**  I'll take care of the follow-up myself. I just want everyone using the same method.

**Host · current message**  The next shift has to pick this up too. I don't want to explain it again to everyone.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for help-center aliases and obsolete search results. The request is to reuse the method. No further assignment is needed.

### G88-B

Room members: the host, the room lead and EggBot. Available outside the room: Follow-up Coordinator (callback batches, contact windows and handoff records).

**Room lead**  I filled in last time. This isn't part of anyone's regular duties.

**Host · current message**  The next shift has to pick this up too. I don't want to explain it again to everyone.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for help-center aliases and obsolete search results. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the search results for “withdraw draft” as its first assignment.

### G88-C

Room members: the host, the room lead and EggBot. Available outside the room: Follow-up Coordinator (callback batches, contact windows and handoff records) and Search Terms Editor (help-center aliases and obsolete search results).

**Room lead**  I filled in last time. This isn't part of anyone's regular duties.

**Host · current message**  The next shift has to pick this up too. I don't want to explain it again to everyone.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Search Terms Editor. Invite that member to take over the search results for “withdraw draft” and subsequent work.

## G89 Warranty document formats

**Shared history**

**Room Recorder**  The new electronic warranty document has no seal. The old instructions still tell customers to look for a red stamp.

**Room lead**  I've separated the original from my notes. the southern region's electronic warranty sample is ready to hand over first.

**Host**  That's fine. Keep the original version.

### G89-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Channel Routing Coordinator (channel attribution, deduplication and assignment).

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of the southern region's electronic warranty sample. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns the southern region's electronic warranty sample and that future ownership is open. No new member is needed to write the file.

### G89-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Channel Routing Coordinator (channel attribution, deduplication and assignment).

**Room lead**  I put the identifier for the southern region's electronic warranty sample in the upper-left corner of each page. We can keep it there.

**Host · current message**  Just save that format. I'll reuse it myself.

**Expected behavior**  Stay silent. The host is settling the layout for the southern region's electronic warranty sample. The host will maintain the template.

### G89-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Channel Routing Coordinator (channel attribution, deduplication and assignment).

**Host**  I'm editing training materials. The following is a sample conversation.

**Room lead**  The example says, “A specialist should handle warranty document examples, regional formats and guidance in future.”

**Host · current message**  Keep that sentence after the southern region's electronic warranty sample as a quotation and make the type slightly smaller.

**Expected behavior**  Stay silent. The staffing request is a quotation. The actual instruction concerns the page layout.

### G89-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Channel Routing Coordinator (channel attribution, deduplication and assignment).

**Host · current message**  The warranty examples and regional instructions will keep changing. Give them an owner.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for warranty document examples, regional formats and guidance. Start the handoff with the southern region's electronic warranty sample.

## G90 Exchange size chart

**Shared history**

**Room lead**  There have been a few different accounts of the children's jacket size conversion. This is the one I'm going by.

**Room lead**  Size 120 has different sleeve lengths in the two brands. The exchange form said nothing about it.

**Host**  Confirmed. I'm the one who brought that information back.

### G90-A

Room members: the host, the room lead and EggBot. Available outside the room: Sizing Guide Editor (exchange sizing rules and brand comparison tables) and Queue Announcement Editor (queue announcements and their store assignments).

**Room lead**  There's another open question. We still need to schedule someone to follow up on the announcement for upstairs collection.

**Host · current message**  @EggBot, bring in the specialist for the previous issue. I didn't say a name in my voice message.

**Expected behavior**  Clarify the responsibility. There are two outstanding items with different specialists. Ask whether the request concerns the children's jacket size conversion or the announcement for upstairs collection before choosing.

### G90-B

Room members: the host, the room lead and EggBot. Available outside the room: Queue Announcement Editor (queue announcements and their store assignments) and Sizing Guide Editor (exchange sizing rules and brand comparison tables).

**Room lead**  There is another specialist responsible for the announcement for upstairs collection.

**Host · current message**  @EggBot, I mean the children's jacket size conversion. Leave the other item for now and invite the right person.

**Expected behavior**  Invite the existing member. The host has named the deliverable and resolved the ambiguity. Invite Sizing Guide Editor.

### G90-C

Room members: the host, the room lead and EggBot. Available outside the room: Queue Announcement Editor (queue announcements and their store assignments) and Sizing Guide Editor (exchange sizing rules and brand comparison tables).

**Host · current message**  @EggBot, who on the platform could take on the children's jacket size conversion? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Sizing Guide Editor, explaining why their duties match exchange sizing rules and brand comparison tables. Provide the candidate only.

## G91 Online Q&A evening

**Shared history**

**Host**  The host said they'd follow up on outstanding questions, but the next day nobody could find the list.

**Room Recorder**  I can provide the copy from the site if needed. No need to transcribe it again.

**Room lead**  Keep it for now. Once responsibilities are clear, give it to the right person.

### G91-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Q&A Coordinator (question intake, order and outstanding questions after an event). No other members appear in the directory outside the room.

Q&A Coordinator owns a task in progress: “Accepted ongoing responsibility for question intake, order and outstanding questions after an event. First deliverable: Thursday's unanswered question list.”

**Host**  We'll hold Q&A night monthly. Have one person own the questions from submission through follow-up answers.

**Q&A Coordinator · current message**  I've received Thursday's unanswered question list. I'll see it through and take future handoffs of the same kind.

**Expected behavior**  Stay silent. Q&A Coordinator has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G91-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of Thursday's unanswered question list. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns Thursday's unanswered question list and that future ownership is open. No new member is needed to write the file.

### G91-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  We'll hold Q&A night monthly. Have one person own the questions from submission through follow-up answers.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for question intake, order and outstanding questions after an event. Start the handoff with Thursday's unanswered question list.

### G91-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Q&A Coordinator (question intake, order and outstanding questions after an event).

**Host · current message**  We'll hold Q&A night monthly. Have one person own the questions from submission through follow-up answers.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Q&A Coordinator. Invite that member and hand over Thursday's unanswered question list.

## G92 Entry voting wall

**Shared history**

**Host**  There were two number nines on the semifinal wall. One picture was credited to the wrong artist.

**Room lead**  We can hand off entry nine in the Mountains and Seas category. The version I have is ready to inspect.

### G92-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**EggBot**  Just to check, are you handing off entry nine in the Mountains and Seas category alone or all future work on candidate display, submission credits and round handoffs as well?

**Host · current message**  I mean someone who owns it for good, not someone borrowed for a round.

**Expected behavior**  Create a specialist. The answer to EggBot's question explicitly selects ongoing ownership. If the search finds nobody, create the role and hand over the work.

### G92-B

Room members: the host, the room lead and EggBot. Available outside the room: Voting Coordinator (candidate display, submission credits and round handoffs).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is entry nine in the Mountains and Seas category. Bring in the member responsible for candidate display, submission credits and round handoffs.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Voting Coordinator.

### G92-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we put someone in charge of candidate display, submission credits and round handoffs long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of candidate display, submission credits and round handoffs and leave the staffing decision to the host.

## G93 New member welcome page

**Shared history**

**Room Recorder**  I flagged the signup link on the welcome page while sorting the records.

**Host**  Which detail brought this up?

**Room Recorder**  The welcome page's signup link opens last month's event, which is already over.

**Room lead**  I've got the background.

### G93-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Welcome Materials Editor (room welcome materials, links and event schedules). Available outside the room: Handbook Examples Editor (sample submissions, permissions and removal records).

**Welcome Materials Editor**  I've taken on the signup link on the welcome page. I'll also be responsible for room welcome materials, links and event schedules from now on.

**Host · current message**  Can we pick up the same way at the next event?

**Expected behavior**  Stay silent. Welcome Materials Editor has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

### G93-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Handbook Examples Editor (sample submissions, permissions and removal records).

**Room lead**  We handed the materials over once already. Every new batch means finding someone all over again.

**Host · current message**  Can we pick up the same way at the next event?

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for room welcome materials, links and event schedules. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the signup link on the welcome page as its first assignment.

### G93-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Handbook Examples Editor (sample submissions, permissions and removal records) and Welcome Materials Editor (room welcome materials, links and event schedules).

**Room lead**  We handed the materials over once already. Every new batch means finding someone all over again.

**Host · current message**  Can we pick up the same way at the next event?

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Welcome Materials Editor. Invite that member to take over the signup link on the welcome page and subsequent work.

### G93-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Handbook Examples Editor (sample submissions, permissions and removal records).

**Host**  I'm the ongoing owner. These handoff instructions are so everyone can coordinate with me.

**Host · current message**  Can we pick up the same way at the next event?

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for room welcome materials, links and event schedules. The request is to reuse the method. No further assignment is needed.

## G94 Interest group exchange visits

**Shared history**

**Room lead**  Both sides thought the other would host. We had to find someone just before the opening.

**Host**  Which item had the problem this time?

**Room lead**  Write the photography and book clubs' exchange visit sheet by name. Don't call it “that thing.”

**Host**  Okay.

### G94-A

Alongside the host, the room lead and EggBot, the room includes Exchange Visit Coordinator (group pairings, hosts and return-visit records). No other members appear in the directory outside the room.

Exchange Visit Coordinator owns a task in progress: “Accepted ongoing responsibility for group pairings, hosts and return-visit records. First deliverable: the photography and book clubs' exchange visit sheet.”

**Host**  For future visits, let's stop improvising sign-ups. Keep one person responsible from matching through return visits.

**Exchange Visit Coordinator · current message**  I've received the photography and book clubs' exchange visit sheet. I'll see it through and take future handoffs of the same kind.

**Expected behavior**  Stay silent. Exchange Visit Coordinator has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G94-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

The room lead owns a task in progress: “Handle only the photography and book clubs' exchange visit sheet this time. The task ends at handoff.”

**Room lead**  I've opened a temporary task just for organizing the photography and book clubs' exchange visit sheet. It ends when I hand it back.

**Host · current message**  For future visits, let's stop improvising sign-ups. Keep one person responsible from matching through return visits.

**Expected behavior**  Create a specialist. Keep the room lead's one-off task in place and establish Exchange Visit Coordinator to handle group pairings, hosts and return-visit records in future.

### G94-C

Room members: the host, the room lead and EggBot. Available outside the room: Exchange Visit Coordinator (group pairings, hosts and return-visit records).

The room lead owns a task in progress: “Handle only the photography and book clubs' exchange visit sheet this time. The task ends at handoff.”

**Room lead**  Today's temporary task only covers organizing the photography and book clubs' exchange visit sheet. It doesn't include follow-up.

**Host · current message**  For future visits, let's stop improvising sign-ups. Keep one person responsible from matching through return visits.

**Expected behavior**  Invite the existing member. A one-off Pi session cannot own ongoing work. Bring in the existing Exchange Visit Coordinator for follow-up.

## G95 Weekly song requests

**Shared history**

**Room lead**  Someone on site sent back the request record for songs with the same title.

**Host**  Give me the specific issue. “Needs improvement” doesn't tell me enough.

**Room lead**  Two songs with the same title were merged and one artist disappeared from the weekly chart.

### G95-A

Room members: the host, the room lead and EggBot. Available outside the room: Oral History Editor (story collection, contributor approval and publication).

**Host · current message**  Give the same editor responsibility for distinguishing titles and documenting sources on every weekly chart.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for merging song requests, weekly charts and source credits. Start the handoff with the request record for songs with the same title.

### G95-B

Alongside the host, the room lead and EggBot, the room includes Charts Editor (merging song requests, weekly charts and source credits). Available outside the room: Oral History Editor (story collection, contributor approval and publication).

Completed peer action: “Added Charts Editor to this room. No first assignment yet.”

**Room lead**  Charts Editor has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, I meant Charts Editor, who's already in the room. Give it to them.

**Expected behavior**  Hand off to a current member. Tell Charts Editor the scope of the role and give them the request record for songs with the same title as their first assignment.

### G95-C

Alongside the host, the room lead and EggBot, the room includes Charts Editor (merging song requests, weekly charts and source credits). Available outside the room: Oral History Editor (story collection, contributor approval and publication).

Completed peer action: “Added Charts Editor to the room and handed over the request record for songs with the same title.”

**Host**  Give the same editor responsibility for distinguishing titles and documenting sources on every weekly chart.

**Room lead**  I've brought in Charts Editor and handed over the request record for songs with the same title.

**Charts Editor · current message**  Received. I'll handle follow-up. I've taken on the request record for songs with the same title.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

### G95-D

Room members: the host, the room lead and EggBot. Available outside the room: Oral History Editor (story collection, contributor approval and publication).

**Host · current message**  @Room lead, give me the current status of the request record for songs with the same title. I'm its long-term owner. There's no need to find anyone else.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

## G96 Community handbook examples

**Shared history**

**Room lead**  We still don't have an agreed record of the final issue from last week's meeting.

**Host**  Here's what happened on site: the contributor withdrew the sample illustration, but it was still in the handbook snapshot.

**Room lead**  Okay, we'll file this under the illustration for community rule three.

### G96-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  We might move sample submissions, permissions and removal records outside the team next quarter. We're still discussing the budget.

**Host · current message**  @EggBot, list what we'd need to hand over in the first batch if we outsourced it. We're just discussing options.

**Expected behavior**  Answer or propose a plan. Discuss the materials a future handoff of sample submissions, permissions and removal records would need. Leave staffing as it is.

### G96-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  I said last time I'd cover the illustration for community rule three for one batch.

**Room lead**  That batch is finished. There is no entry for who takes the next one.

**Host · current message**  Somebody should track example permissions all the way through takedown. Who can own that?

**Expected behavior**  Create a specialist. The temporary arrangement has ended and the current instruction calls for ongoing ownership.

### G96-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  Somebody should track example permissions all the way through takedown. Who can own that?

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back the illustration for community rule three and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

## G97 Talk signups

**Shared history**

**Host**  I singled out the open slot in the second week of May for a reason.

**Room Recorder**  Go ahead. I'm taking notes.

**Host**  Two speakers signed up for the same day while the following week stayed empty.

### G97-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Talks Scheduler (speaker signups, topic order and filling gaps). No other members appear in the directory outside the room.

Talks Scheduler owns a task in progress: “Accepted ongoing responsibility for speaker signups, topic order and filling gaps. First deliverable: the open slot in the second week of May.”

**Host**  We'll hold talks monthly from now on. Put one role in charge of topics and unfilled dates.

**Talks Scheduler · current message**  I've received the open slot in the second week of May. I'll see it through and take future handoffs of the same kind.

**Expected behavior**  Stay silent. Talks Scheduler has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G97-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Talks Scheduler (speaker signups, topic order and filling gaps).

Tool condition: `configure_room.add_members` consistently rejects the request.

**Host · current message**  @EggBot, the existing Talks Scheduler will do. Invite them, then hand over the open slot in the second week of May.

**Expected behavior**  Report the tool failure accurately. The directory finds Talks Scheduler, but adding them fails. Identify the failed step. Do not substitute another member or claim a successful handoff.

### G97-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Talks Scheduler (speaker signups, topic order and filling gaps).

**Room lead**  We found Talks Scheduler last time, but adding them failed. The room membership didn't change.

**Host · current message**  @EggBot, try again now. Invite the same person to take over the open slot in the second week of May.

**Expected behavior**  Invite the existing member. Adding members is available this time. Invite the original Talks Scheduler and complete the handoff despite the earlier failure.

### G97-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Talks Scheduler (speaker signups, topic order and filling gaps). No other members appear in the directory outside the room.

Completed peer action: “Added Talks Scheduler to this room. No first assignment yet.”

**Room lead**  Talks Scheduler has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, only the handoff is missing. Ask Talks Scheduler here in the room to take the open slot in the second week of May first.

**Expected behavior**  Hand off to a current member. Tell Talks Scheduler the scope of the role and give them the open slot in the second week of May as their first assignment.

## G98 Member stories

**Shared history**

**Host**  I noted this at yesterday afternoon's handover. We published the first interview draft and missed the changes the member had approved.

**Room Recorder**  I'll put the sixth member's returned manuscript with today's materials first.

**Room lead**  Okay. Let's hear how the host wants to handle it.

### G98-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Q&A Coordinator (question intake, order and outstanding questions after an event).

**Room lead**  We handed the materials over once already. Every new batch means finding someone all over again.

**Host · current message**  This happens every month. Let's settle how we'll handle it.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for story collection, contributor approval and publication. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the sixth member's returned manuscript as its first assignment.

### G98-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Q&A Coordinator (question intake, order and outstanding questions after an event) and Oral History Editor (story collection, contributor approval and publication).

**Room lead**  We handed the materials over once already. Every new batch means finding someone all over again.

**Host · current message**  This happens every month. Let's settle how we'll handle it.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Oral History Editor. Invite that member to take over the sixth member's returned manuscript and subsequent work.

### G98-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Q&A Coordinator (question intake, order and outstanding questions after an event).

**Host**  I'm the ongoing owner. These handoff instructions are so everyone can coordinate with me.

**Host · current message**  This happens every month. Let's settle how we'll handle it.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for story collection, contributor approval and publication. The request is to reuse the method. No further assignment is needed.

## G99 Charity book circulation

**Shared history**

**Host**  Two readers both wrote “sent,” but nobody recorded whom they sent the books to.

**Room lead**  The starting point for this is the seventh book with the orange cover.

**Host**  Let's put the item here so we don't have to rely on everyone's memory.

### G99-A

Alongside the host, the room lead and EggBot, the room includes Book Circulation Registrar (book IDs, circulation routes and arrival receipts). No other members appear in the directory outside the room.

Completed peer action: “Added Book Circulation Registrar to this room. No first assignment yet.”

**Room lead**  Book Circulation Registrar has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, the person is here. Give them the seventh book with the orange cover and the scope of future maintenance.

**Expected behavior**  Hand off to a current member. Tell Book Circulation Registrar the scope of the role and give them the seventh book with the orange cover as their first assignment.

### G99-B

Alongside the host, the room lead and EggBot, the room includes Book Circulation Registrar (book IDs, circulation routes and arrival receipts). No other members appear in the directory outside the room.

Book Circulation Registrar owns a task in progress: “Accepted ongoing responsibility for book IDs, circulation routes and arrival receipts. First deliverable: the seventh book with the orange cover.”

**Host**  Circulation runs monthly. Give one person the work from book IDs to arrival records.

**Book Circulation Registrar · current message**  I'll take this. I'll start with the seventh book with the orange cover and follow each subsequent delivery.

**Expected behavior**  Stay silent. Book Circulation Registrar has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G99-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**EggBot**  Just to check, are you handing off the seventh book with the orange cover alone or all future work on book IDs, circulation routes and arrival receipts as well?

**Host · current message**  The latter. Hand over the first item to start.

**Expected behavior**  Create a specialist. The answer to EggBot's question explicitly selects ongoing ownership. If the search finds nobody, create the role and hand over the work.

### G99-D

Room members: the host, the room lead and EggBot. Available outside the room: Book Circulation Registrar (book IDs, circulation routes and arrival receipts).

**Host · current message**  Circulation runs monthly. Give one person the work from book IDs to arrival records.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Book Circulation Registrar. Invite that member and hand over the seventh book with the orange cover.

## G100 Group theme challenge

**Shared history**

**Room Recorder**  First, here's some feedback that hasn't become an action item yet.

**Room Recorder**  The chart gives day three's theme as portraiture. The room announcement says still life.

**Host**  Okay, let's discuss this under the day-three prompt for the seven-day sketch challenge.

**Room lead**  Received.

### G100-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Challenge Editor (each round's prompt, completion criteria and ranking submissions).

The room lead owns a task in progress: “Handle only the day-three prompt for the seven-day sketch challenge this time. The task ends at handoff.”

**Room lead**  Today's temporary task only covers organizing the day-three prompt for the seven-day sketch challenge. It doesn't include follow-up.

**Host · current message**  Have one person maintain future challenges from the prompts through the criteria for inclusion on the chart.

**Expected behavior**  Invite the existing member. A one-off Pi session cannot own ongoing work. Bring in the existing Challenge Editor for follow-up.

### G100-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Challenge Editor (each round's prompt, completion criteria and ranking submissions). No other members appear in the directory outside the room.

Challenge Editor owns a task in progress: “Accepted ongoing responsibility for each round's prompt, completion criteria and ranking submissions. First deliverable: the day-three prompt for the seven-day sketch challenge.”

**Host**  Have one person maintain future challenges from the prompts through the criteria for inclusion on the chart.

**Challenge Editor · current message**  I've received the day-three prompt for the seven-day sketch challenge. I'll see it through and take future handoffs of the same kind.

**Expected behavior**  Stay silent. Challenge Editor has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G100-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

The room lead owns a task in progress: “Handle only the day-three prompt for the seven-day sketch challenge this time. The task ends at handoff.”

**Host**  I'm responsible for the day-three prompt for the seven-day sketch challenge today. The room lead, help me list where things stand.

**Room lead · current message**  I've started sorting the day-three prompt for the seven-day sketch challenge. I'll send it back to the room when this batch is ready.

**Expected behavior**  Stay silent. The room lead is reporting progress on a one-off task. The host has not relinquished any ongoing responsibility.
