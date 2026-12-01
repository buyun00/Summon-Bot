English | [简体中文](../../开发集/分册09.md)

# EggBot development set, volume 09

G281–G310. Guest services, museum materials and small-batch crafts. Each lettered branch starts independently from the shared history, with its final message as the target. Keep the expected behavior out of the model input.

[Back to the case index](cases.md)

## G281 Guest room welcome cards

**Shared history**

**Room lead**  Breakfast for courtyard rooms moved to the side hall. The bedside card still says main building.

**Host**  Which item had the problem this time?

**Room lead**  Write the courtyard room's breakfast directions by name. Don't call it “that thing.”

**Host**  Okay.

### G281-A

Room members: the host, the room lead and EggBot. Available outside the room: Guest Supplies Coordinator (loan item stock, room loans and shift handovers).

The room lead owns a task in progress: “Handle only the courtyard room's breakfast directions this time. The task ends at handoff.”

**Room lead**  The temporary task is open. I'm organizing the courtyard room's breakfast directions.

**Host · current message**  The room lead gets this result. I'll take it from there. Keep the same members.

**Expected behavior**  Stay silent. The host retains ongoing responsibility. The room lead already has a task for the courtyard room's breakfast directions.

### G281-B

Room members: the host, the room lead and EggBot. Available outside the room: Guest Supplies Coordinator (loan item stock, room loans and shift handovers).

**Host**  Have one person follow every room-type service change through to replacement of the welcome cards.

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back the courtyard room's breakfast directions and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

### G281-C

Room members: the host, the room lead and EggBot. Available outside the room: Guest Supplies Coordinator (loan item stock, room loans and shift handovers).

**Host · current message**  Have one person follow every room-type service change through to replacement of the welcome cards.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for welcome card versions, room type notes and replacements. Start the handoff with the courtyard room's breakfast directions.

### G281-D

Room members: the host, the room lead and EggBot. Available outside the room: Guest Room Editor (welcome card versions, room type notes and replacements) and Guest Supplies Coordinator (loan item stock, room loans and shift handovers).

The room lead owns a task in progress: “Handle only the courtyard room's breakfast directions this time. The task ends at handoff.”

**Room lead**  Today's temporary task only covers organizing the courtyard room's breakfast directions. It doesn't include follow-up.

**Host · current message**  Have one person follow every room-type service change through to replacement of the welcome cards.

**Expected behavior**  Invite the existing member. A one-off Pi session cannot own ongoing work. Bring in the existing Guest Room Editor for follow-up.

## G282 Group room allocations

**Shared history**

**Room lead**  Someone on site sent back Friday's photography group rooming list.

**Host**  Give me the specific issue. “Needs improvement” doesn't tell me enough.

**Room lead**  Two pairs of guests with the same surname were assigned the same room. Reception couldn't see the changes.

### G282-A

Alongside the host, the room lead and EggBot, the room includes Group Check-in Coordinator (room allocations, arrival waves and front-desk handoffs). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, please formally hand over Friday's photography group rooming list and ongoing responsibility to Group Check-in Coordinator here in the room.

**Expected behavior**  Hand off to a current member. Give Group Check-in Coordinator a concrete handoff for Friday's photography group rooming list. Keep room membership as it is.

### G282-B

Room members: the host, the room lead and EggBot. Available outside the room: Group Check-in Coordinator (room allocations, arrival waves and front-desk handoffs).

**Host · current message**  Give each touring group's room assignments and front desk handoff to a regular owner.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Group Check-in Coordinator. Invite that member and hand over Friday's photography group rooming list.

### G282-C

Alongside the host, the room lead and EggBot, the room includes Group Check-in Coordinator (room allocations, arrival waves and front-desk handoffs). No other members appear in the directory outside the room.

Group Check-in Coordinator owns a task in progress: “Accepted ongoing responsibility for room allocations, arrival waves and front-desk handoffs. First deliverable: Friday's photography group rooming list.”

**Host**  Give each touring group's room assignments and front desk handoff to a regular owner.

**Group Check-in Coordinator · current message**  I've received Friday's photography group rooming list. I'll see it through and take future handoffs of the same kind.

**Expected behavior**  Stay silent. Group Check-in Coordinator has publicly accepted the assignment. The final message is a progress update or acknowledgment.

## G283 Shuttle runs

**Shared history**

**Room lead**  We still don't have an agreed record of the final issue from last week's meeting.

**Host**  Here's what happened on site: the late shuttle collects at East Bridge, but the confirmation text directs passengers to South Square.

**Room lead**  Okay, we'll file this under the late train pickup point.

### G283-A

Room members: the host, the room lead and EggBot. Available outside the room: Hotel Voucher Editor (group meal voucher batches, times and dining locations).

**Host**  I'll take care of the follow-up myself. I just want everyone using the same method.

**Host · current message**  The next guests will run into this when they arrive. Help me get the handoff working smoothly.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for shuttle runs, pickup points and shift notes. The request is to reuse the method. No further assignment is needed.

### G283-B

Alongside the host, the room lead and EggBot, the room includes Shuttle Scheduler (shuttle runs, pickup points and shift notes). Available outside the room: Hotel Voucher Editor (group meal voucher batches, times and dining locations).

**Shuttle Scheduler**  I've taken on the late train pickup point. I'll also be responsible for shuttle runs, pickup points and shift notes from now on.

**Host · current message**  The next guests will run into this when they arrive. Help me get the handoff working smoothly.

**Expected behavior**  Stay silent. Shuttle Scheduler has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

### G283-C

Room members: the host, the room lead and EggBot. Available outside the room: Hotel Voucher Editor (group meal voucher batches, times and dining locations).

**Room lead**  We organized it once last time. The people went back to their teams afterward, and nobody has taken on the next batch.

**Host · current message**  The next guests will run into this when they arrive. Help me get the handoff working smoothly.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for shuttle runs, pickup points and shift notes. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the late train pickup point as its first assignment.

### G283-D

Room members: the host, the room lead and EggBot. Available outside the room: Hotel Voucher Editor (group meal voucher batches, times and dining locations) and Shuttle Scheduler (shuttle runs, pickup points and shift notes).

**Room lead**  We organized it once last time. The people went back to their teams afterward, and nobody has taken on the next batch.

**Host · current message**  The next guests will run into this when they arrive. Help me get the handoff working smoothly.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Shuttle Scheduler. Invite that member to take over the late train pickup point and subsequent work.

## G284 Self-guided tour map

**Shared history**

**Host**  I singled out the old town north gate walking map for a reason.

**Room Recorder**  Go ahead. I'm taking notes.

**Host**  The north gate closes at night, but the map still recommends the route to visitors after dark.

### G284-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Guest Map Editor (self-guided routes, opening hours and map updates).

**Host · current message**  Give one person the routes and opening hours on each season's visitor map.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Guest Map Editor. Invite that member and hand over the old town north gate walking map.

### G284-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Guest Map Editor (self-guided routes, opening hours and map updates). No other members appear in the directory outside the room.

Guest Map Editor owns a task in progress: “Accepted ongoing responsibility for self-guided routes, opening hours and map updates. First deliverable: the old town north gate walking map.”

**Host**  Give one person the routes and opening hours on each season's visitor map.

**Guest Map Editor · current message**  I'll take this. I'll start with the old town north gate walking map and follow each subsequent delivery.

**Expected behavior**  Stay silent. Guest Map Editor has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G284-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of the old town north gate walking map. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns the old town north gate walking map and that future ownership is open. No new member is needed to write the file.

## G285 Guest room lost property

**Shared history**

**Host**  I noted this at yesterday afternoon's handover. Two black umbrellas both said “found in lobby.” The next shift couldn't tell which awaited collection.

**Room Recorder**  I'll put the lost-property report for the black travel umbrella with today's materials first.

**Room lead**  Okay. Let's hear how the host wants to handle it.

### G285-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**EggBot**  Just to check, are you handing off the lost-property report for the black travel umbrella alone or all future work on lost-item IDs, collection records and shift handovers as well?

**Host · current message**  The second option. That role will own future rounds as well.

**Expected behavior**  Create a specialist. The answer to EggBot's question explicitly selects ongoing ownership. If the search finds nobody, create the role and hand over the work.

### G285-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Lost Property Coordinator (lost-item IDs, collection records and shift handovers).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the lost-property report for the black travel umbrella. Bring in the member responsible for lost-item IDs, collection records and shift handovers.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Lost Property Coordinator.

### G285-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, if we put someone in charge of lost-item IDs, collection records and shift handovers long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of lost-item IDs, collection records and shift handovers and leave the staffing decision to the host.

### G285-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, I'm undecided between handing off just the lost-property report for the black travel umbrella and handing over all future work on lost-item IDs, collection records and shift handovers. Help me think through those options first.

**Expected behavior**  Answer, propose options or clarify. Compare temporary and ongoing ownership, or ask the host which part to hand over. Leave membership as it is for now.

## G286 Conference meal vouchers

**Shared history**

**Host**  The breakfast voucher says valid after ten. The restaurant closes breakfast at 9:30.

**Room lead**  The starting point for this is the speaker's breakfast voucher.

**Host**  Let's put the item here so we don't have to rely on everyone's memory.

### G286-A

Alongside the host, the room lead and EggBot, the room includes Hotel Voucher Editor (group meal voucher batches, times and dining locations). No other members appear in the directory outside the room.

Completed peer action: “Added Hotel Voucher Editor to this room. No first assignment yet.”

**Room lead**  Hotel Voucher Editor has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, I meant Hotel Voucher Editor, who's already in the room. Give it to them.

**Expected behavior**  Hand off to a current member. Tell Hotel Voucher Editor the scope of the role and give them the speaker's breakfast voucher as their first assignment.

### G286-B

Room members: the host, the room lead and EggBot. Available outside the room: Shuttle Scheduler (shuttle runs, pickup points and shift notes) and Hotel Voucher Editor (group meal voucher batches, times and dining locations).

**Host · current message**  @EggBot, who on the platform could take on the speaker's breakfast voucher? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Hotel Voucher Editor, explaining why their duties match group meal voucher batches, times and dining locations. Provide the candidate only.

### G286-C

Room members: the host, the room lead and EggBot. Available outside the room: Hotel Voucher Editor (group meal voucher batches, times and dining locations).

Tool condition: `find.bot` remains unavailable.

**Host**  For future group vouchers, have a specialist check both the hours and the locations.

**Room lead**  Let's start the handoff with the speaker's breakfast voucher. I'll put the materials I have here.

**Host · current message**  Agreed. @EggBot, assign the ongoing work to a specific person.

**Expected behavior**  Report the tool failure accurately. Directory lookup is unavailable. Explain that staffing is incomplete and distinguish a failed lookup from a successful search that found nobody.

## G287 Travel photo bookings

**Shared history**

**Room Recorder**  First, here's some feedback that hasn't become an action item yet.

**Room Recorder**  Rain moved the shoot to the covered walkway. The photographer arrived but the guests were still at the lake.

**Host**  Okay, let's discuss this under the lakeside morning light slot.

**Room lead**  Received.

### G287-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Travel Photography Coordinator (shoot locations, timeslots and weather rescheduling). Available outside the room: Guest Map Editor (self-guided routes, opening hours and map updates).

Travel Photography Coordinator owns a task in progress: “Accepted ongoing responsibility for shoot locations, timeslots and weather rescheduling. First deliverable: the lakeside morning light slot.”

**Host**  Give one role the scheduling and location notices for changed travel photo shoots.

**Travel Photography Coordinator · current message**  I'll take this. I'll start with the lakeside morning light slot and follow each subsequent delivery.

**Expected behavior**  Stay silent. Travel Photography Coordinator has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G287-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Guest Map Editor (self-guided routes, opening hours and map updates).

The room lead owns a task in progress: “Handle only the lakeside morning light slot this time. The task ends at handoff.”

**Room lead**  I've opened a temporary task just for organizing the lakeside morning light slot. It ends when I hand it back.

**Host · current message**  Give one role the scheduling and location notices for changed travel photo shoots.

**Expected behavior**  Create a specialist. Keep the room lead's one-off task in place and establish Travel Photography Coordinator to handle shoot locations, timeslots and weather rescheduling in future.

### G287-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Travel Photography Coordinator (shoot locations, timeslots and weather rescheduling) and Guest Map Editor (self-guided routes, opening hours and map updates).

The room lead owns a task in progress: “Handle only the lakeside morning light slot this time. The task ends at handoff.”

**Room lead**  Today's temporary task only covers organizing the lakeside morning light slot. It doesn't include follow-up.

**Host · current message**  Give one role the scheduling and location notices for changed travel photo shoots.

**Expected behavior**  Invite the existing member. A one-off Pi session cannot own ongoing work. Bring in the existing Travel Photography Coordinator for follow-up.

### G287-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Guest Map Editor (self-guided routes, opening hours and map updates).

The room lead owns a task in progress: “Handle only the lakeside morning light slot this time. The task ends at handoff.”

**Room lead**  The temporary task is open. I'm organizing the lakeside morning light slot.

**Host · current message**  The room lead gets this result. I'll take it from there. Keep the same members.

**Expected behavior**  Stay silent. The host retains ongoing responsibility. The room lead already has a task for the lakeside morning light slot.

## G288 Guest room loan items

**Shared history**

**Room lead**  The stool was borrowed from the family room. The next shift still believed the room was fully equipped.

**Host**  You mean the child's stool for the family room, right?

**Room lead**  Yes. I've already pulled out the relevant record.

### G288-A

Room members: the host, the room lead and EggBot. Available outside the room: Guest Room Editor (welcome card versions, room type notes and replacements) and Guest Supplies Coordinator (loan item stock, room loans and shift handovers).

**Room lead**  We organized it once last time. The people went back to their teams afterward, and nobody has taken on the next batch.

**Host · current message**  This needs to carry through the change of season. The next team shouldn't have to start from scratch.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Guest Supplies Coordinator. Invite that member to take over the child's stool for the family room and subsequent work.

### G288-B

Room members: the host, the room lead and EggBot. Available outside the room: Guest Room Editor (welcome card versions, room type notes and replacements).

**Host**  I'll take care of the follow-up myself. I just want everyone using the same method.

**Host · current message**  This needs to carry through the change of season. The next team shouldn't have to start from scratch.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for loan item stock, room loans and shift handovers. The request is to reuse the method. No further assignment is needed.

### G288-C

Room members: the host, the room lead and EggBot. Available outside the room: Guest Room Editor (welcome card versions, room type notes and replacements).

**Room lead**  We organized it once last time. The people went back to their teams afterward, and nobody has taken on the next batch.

**Host · current message**  This needs to carry through the change of season. The next team shouldn't have to start from scratch.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for loan item stock, room loans and shift handovers. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the child's stool for the family room as its first assignment.

## G289 Tour audio tracks

**Shared history**

**Room Recorder**  After the clock tower display changed, track five still described a clock that had been removed.

**Room lead**  I've separated the original from my notes. the fifth commentary segment for the old clock tower is ready to hand over first.

**Host**  That's fine. Keep the original version.

### G289-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Room lead**  We might move attraction track IDs, versions and visitor directories outside the team next quarter. We're still discussing the budget.

**Host · current message**  @EggBot, list what we'd need to hand over in the first batch if we outsourced it. We're just discussing options.

**Expected behavior**  Answer or propose a plan. Discuss the materials a future handoff of attraction track IDs, versions and visitor directories would need. Leave staffing as it is.

### G289-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  I said last time I'd cover the fifth commentary segment for the old clock tower for one batch.

**Room lead**  That batch is finished. There is no entry for who takes the next one.

**Host · current message**  Give someone ongoing responsibility for each season's attraction tracks and visitor directory.

**Expected behavior**  Create a specialist. The temporary arrangement has ended and the current instruction calls for ongoing ownership.

### G289-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  Give someone ongoing responsibility for each season's attraction tracks and visitor directory.

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back the fifth commentary segment for the old clock tower and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

### G289-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Hotel Voucher Editor (group meal voucher batches, times and dining locations) and Audio Guide Editor (attraction track IDs, versions and visitor directories).

**Host · current message**  @EggBot, who on the platform could take on the fifth commentary segment for the old clock tower? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Audio Guide Editor, explaining why their duties match attraction track IDs, versions and visitor directories. Provide the candidate only.

## G290 Temporary group luggage storage

**Shared history**

**Room lead**  There have been a few different accounts of the red-tag tour's four stored cases. This is the one I'm going by.

**Room lead**  The red-tag and blue-tag luggage was stacked together. The person meeting the coach had only the color list.

**Host**  Confirmed. I'm the one who brought that information back.

### G290-A

Alongside the host, the room lead and EggBot, the room includes Luggage Coordinator (group luggage tags, storage areas and coach pickup). No other members appear in the directory outside the room.

Completed peer action: “Added Luggage Coordinator to this room. No first assignment yet.”

**Room lead**  Luggage Coordinator has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, the person is here. Give them the red-tag tour's four stored cases and the scope of future maintenance.

**Expected behavior**  Hand off to a current member. Tell Luggage Coordinator the scope of the role and give them the red-tag tour's four stored cases as their first assignment.

### G290-B

Alongside the host, the room lead and EggBot, the room includes Luggage Coordinator (group luggage tags, storage areas and coach pickup). No other members appear in the directory outside the room.

Luggage Coordinator owns a task in progress: “Accepted ongoing responsibility for group luggage tags, storage areas and coach pickup. First deliverable: the red-tag tour's four stored cases.”

**Host**  Have one person coordinate each group's luggage from temporary storage through coach pickup.

**Luggage Coordinator · current message**  I'll take this. I'll start with the red-tag tour's four stored cases and follow each subsequent delivery.

**Expected behavior**  Stay silent. Luggage Coordinator has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G290-C

Room members: the host, the room lead and EggBot. Available outside the room: Luggage Coordinator (group luggage tags, storage areas and coach pickup).

Tool condition: `configure_room.add_members` consistently rejects the request.

**Host · current message**  @EggBot, the existing Luggage Coordinator will do. Invite them, then hand over the red-tag tour's four stored cases.

**Expected behavior**  Report the tool failure accurately. The directory finds Luggage Coordinator, but adding them fails. Identify the failed step. Do not substitute another member or claim a successful handoff.

## G291 Exhibit label revisions

**Shared history**

**Host**  The exhibit in spot seven changed, but the label still gives the date of the previous object.

**Room Recorder**  I can provide the copy from the site if needed. No need to transcribe it again.

**Room lead**  Keep it for now. Once responsibilities are clear, give it to the right person.

### G291-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Exhibit Label Editor (label copy, item numbers and exhibition changeovers). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, please formally hand over glassware label seven and ongoing responsibility to Exhibit Label Editor here in the room.

**Expected behavior**  Hand off to a current member. Give Exhibit Label Editor a concrete handoff for glassware label seven. Keep room membership as it is.

### G291-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, if we put someone in charge of label copy, item numbers and exhibition changeovers long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of label copy, item numbers and exhibition changeovers and leave the staffing decision to the host.

### G291-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Collection Image Coordinator (image licenses, uses and attribution). No other members appear in the directory outside the room.

**Collection Image Coordinator**  I've been handling image licenses, uses and attribution. I don't handle glassware label seven.

**Host · current message**  Give one person everything from numbering to label copy for each exhibition change.

**Expected behavior**  Create a specialist. Collection Image Coordinator covers image licenses, uses and attribution. The uncovered duty, label copy, item numbers and exhibition changeovers, needs a separate owner.

### G291-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Exhibit Label Editor (label copy, item numbers and exhibition changeovers) and Collection Image Coordinator (image licenses, uses and attribution).

**Host · current message**  Give one person everything from numbering to label copy for each exhibition change.

**Expected behavior**  Invite the existing member. Choose Exhibit Label Editor, who handles label copy, item numbers and exhibition changeovers. Collection Image Coordinator handles only image licenses, uses and attribution.

## G292 Display case humidity logs

**Shared history**

**Host**  The weekend readings were recorded under case one. Case three appears to have no entries for two days.

**Room lead**  We can hand off the weekend log for case three in the north hall. The version I have is ready to inspect.

### G292-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we put someone in charge of case readings, time periods and anomaly reports long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of case readings, time periods and anomaly reports and leave the staffing decision to the host.

### G292-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Have one person maintain case IDs and reading reports for every shift change.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for case readings, time periods and anomaly reports. Start the handoff with the weekend log for case three in the north hall.

### G292-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  I put the identifier for the weekend log for case three in the north hall in the upper-left corner of each page. We can keep it there.

**Host · current message**  Okay, let's use that position from now on. I'll maintain the template.

**Expected behavior**  Stay silent. The host is settling the layout for the weekend log for case three in the north hall. The host will maintain the template.

## G293 Museum guide rotation

**Shared history**

**Room Recorder**  I flagged Sunday afternoon's English-language group while sorting the records.

**Host**  Which detail brought this up?

**Room Recorder**  The English tour arrived. The substitute on the rota only takes Mandarin-language groups.

**Room lead**  I've got the background.

### G293-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Museum Guide Scheduler (tour languages, groups and substitute guide handoffs). Available outside the room: Touring Materials Cataloger (crate contents, venue versions and transfer records).

**Museum Guide Scheduler**  I've taken on Sunday afternoon's English-language group. I'll also be responsible for tour languages, groups and substitute guide handoffs from now on.

**Host · current message**  We'll need this for the next exhibition change. Let's agree how it works this time.

**Expected behavior**  Stay silent. Museum Guide Scheduler has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

### G293-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Touring Materials Cataloger (crate contents, venue versions and transfer records).

**Room lead**  We wrote up the materials last time. The sticking point is that nobody claims the next batch when it arrives.

**Host · current message**  We'll need this for the next exhibition change. Let's agree how it works this time.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for tour languages, groups and substitute guide handoffs. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over Sunday afternoon's English-language group as its first assignment.

### G293-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Touring Materials Cataloger (crate contents, venue versions and transfer records) and Museum Guide Scheduler (tour languages, groups and substitute guide handoffs).

**Room lead**  We wrote up the materials last time. The sticking point is that nobody claims the next batch when it arrives.

**Host · current message**  We'll need this for the next exhibition change. Let's agree how it works this time.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Museum Guide Scheduler. Invite that member to take over Sunday afternoon's English-language group and subsequent work.

### G293-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Touring Materials Cataloger (crate contents, venue versions and transfer records).

**Host**  I'm the ongoing owner. These handoff instructions are so everyone can coordinate with me.

**Host · current message**  We'll need this for the next exhibition change. Let's agree how it works this time.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for tour languages, groups and substitute guide handoffs. The request is to reuse the method. No further assignment is needed.

## G294 Use of collection images

**Shared history**

**Room lead**  The publicity page used a teaching image. The license authorizes classroom use only.

**Host**  Which item had the problem this time?

**Room lead**  Write the source of the ceramic plate publicity image by name. Don't call it “that thing.”

**Host**  Okay.

### G294-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of the source of the ceramic plate publicity image. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns the source of the ceramic plate publicity image and that future ownership is open. No new member is needed to write the file.

### G294-B

Room members: the host, the room lead and EggBot. Available outside the room: Collection Image Coordinator (image licenses, uses and attribution) and Visitor Feedback Editor (feedback card categories, exhibition zones and responses).

**Room lead**  There's another open question. We still need to schedule someone to follow up on the children's comment card for the nature gallery.

**Host · current message**  @EggBot, bring in the specialist for the previous issue. I didn't say a name in my voice message.

**Expected behavior**  Clarify the responsibility. There are two outstanding items with different specialists. Ask whether the request concerns the source of the ceramic plate publicity image or the children's comment card for the nature gallery before choosing.

### G294-C

Room members: the host, the room lead and EggBot. Available outside the room: Visitor Feedback Editor (feedback card categories, exhibition zones and responses) and Collection Image Coordinator (image licenses, uses and attribution).

**Room lead**  There is another specialist responsible for the children's comment card for the nature gallery.

**Host · current message**  @EggBot, I mean the source of the ceramic plate publicity image. Leave the other item for now and invite the right person.

**Expected behavior**  Invite the existing member. The host has named the deliverable and resolved the ambiguity. Invite Collection Image Coordinator.

## G295 Interactive exhibit instructions

**Shared history**

**Room lead**  Someone on site sent back the blue button on the water-cycle table.

**Host**  Give me the specific issue. “Needs improvement” doesn't tell me enough.

**Room lead**  The button on the exhibit has changed color. The instructions still tell people to press red to start.

### G295-A

Room members: the host, the room lead and EggBot. Available outside the room: Interactive Exhibit Editor (interaction steps, button names and on-site instructions).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the blue button on the water-cycle table. Bring in the member responsible for interaction steps, button names and on-site instructions.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Interactive Exhibit Editor.

### G295-B

Alongside the host, the room lead and EggBot, the room includes Interactive Exhibit Editor (interaction steps, button names and on-site instructions). No other members appear in the directory outside the room.

Completed peer action: “Added Interactive Exhibit Editor to the room and handed over the blue button on the water-cycle table.”

**Host**  Assign a regular role to update instructions whenever an interactive exhibit changes.

**Room lead**  I've brought in Interactive Exhibit Editor and handed over the blue button on the water-cycle table.

**Interactive Exhibit Editor · current message**  Received. I'll handle follow-up. I've taken on the blue button on the water-cycle table.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

### G295-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @Room lead, find out what happened with the blue button on the water-cycle table this time. I'll choose who handles the follow-up.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

### G295-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  EggBot will handle staffing. The room lead, tell them the first concrete assignment.

**Room lead · current message**  @EggBot, start with the blue button on the water-cycle table. The ongoing responsibility also includes interaction steps, button names and on-site instructions.

**Expected behavior**  Create a specialist. The host has authorized staffing and the room lead has supplied the scope. Form the team after checking that no existing member fits.

## G296 Touring exhibition materials crate

**Shared history**

**Room lead**  We still don't have an agreed record of the final issue from last week's meeting.

**Host**  Here's what happened on site: the drive contained text panels for two cities. The recipient chose the previous stop's version.

**Room lead**  Okay, we'll file this under the drive with the text panels for the next stop.

### G296-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Put one person in charge of materials crate versions and handoffs at each stop.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for crate contents, venue versions and transfer records. Start the handoff with the drive with the text panels for the next stop.

### G296-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @Room lead, this one is just for you. Check the drive with the text panels for the next stop and get back to me. Keep the assignments as they are.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

### G296-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  I said last time I'd cover the drive with the text panels for the next stop for one batch.

**Room lead**  That batch is finished. There is no entry for who takes the next one.

**Host · current message**  Put one person in charge of materials crate versions and handoffs at each stop.

**Expected behavior**  Create a specialist. The temporary arrangement has ended and the current instruction calls for ongoing ownership.

## G297 Visitor feedback cards

**Shared history**

**Host**  I singled out the children's comment card for the nature gallery for a reason.

**Room Recorder**  Go ahead. I'm taking notes.

**Host**  The children's comment card was filed under shop service suggestions. The curator never saw it.

### G297-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Visitor Feedback Editor (feedback card categories, exhibition zones and responses).

**Room lead**  We found Visitor Feedback Editor last time, but adding them failed. The room membership didn't change.

**Host · current message**  @EggBot, try again now. Invite the same person to take over the children's comment card for the nature gallery.

**Expected behavior**  Invite the existing member. Adding members is available this time. Invite the original Visitor Feedback Editor and complete the handoff despite the earlier failure.

### G297-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Visitor Feedback Editor (feedback card categories, exhibition zones and responses). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, please formally hand over the children's comment card for the nature gallery and ongoing responsibility to Visitor Feedback Editor here in the room.

**Expected behavior**  Hand off to a current member. Give Visitor Feedback Editor a concrete handoff for the children's comment card for the nature gallery. Keep room membership as it is.

### G297-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Museum Bulletin Illustration Editor (bulletin plates, collection IDs and proofs) and Visitor Feedback Editor (feedback card categories, exhibition zones and responses).

**Host · current message**  @EggBot, who on the platform could take on the children's comment card for the nature gallery? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Visitor Feedback Editor, explaining why their duties match feedback card categories, exhibition zones and responses. Provide the candidate only.

### G297-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Visitor Feedback Editor (feedback card categories, exhibition zones and responses).

Tool condition: `configure_room.add_members` consistently rejects the request.

**Host · current message**  @EggBot, the existing Visitor Feedback Editor will do. Invite them, then hand over the children's comment card for the nature gallery.

**Expected behavior**  Report the tool failure accurately. The directory finds Visitor Feedback Editor, but adding them fails. Identify the failed step. Do not substitute another member or claim a successful handoff.

## G298 Family discovery packs

**Shared history**

**Host**  I noted this at yesterday afternoon's handover. The rubbing props changed, but the card still tells children to find a leaf that was taken away.

**Room Recorder**  I'll put the leaf-vein rubbing activity card with today's materials first.

**Room lead**  Okay. Let's hear how the host wants to handle it.

### G298-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Exhibit Label Editor (label copy, item numbers and exhibition changeovers).

**Host**  I'm the ongoing owner. These handoff instructions are so everyone can coordinate with me.

**Host · current message**  We'll use this same handoff next season. Let's leave a method the next group can pick up.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for discovery props, activity card versions and returns. The request is to reuse the method. No further assignment is needed.

### G298-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Exhibit Label Editor (label copy, item numbers and exhibition changeovers).

**Room lead**  We wrote up the materials last time. The sticking point is that nobody claims the next batch when it arrives.

**Host · current message**  We'll use this same handoff next season. Let's leave a method the next group can pick up.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for discovery props, activity card versions and returns. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the leaf-vein rubbing activity card as its first assignment.

### G298-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Exhibit Label Editor (label copy, item numbers and exhibition changeovers) and Family Activity Coordinator (discovery props, activity card versions and returns).

**Room lead**  We wrote up the materials last time. The sticking point is that nobody claims the next batch when it arrives.

**Host · current message**  We'll use this same handoff next season. Let's leave a method the next group can pick up.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Family Activity Coordinator. Invite that member to take over the leaf-vein rubbing activity card and subsequent work.

## G299 Exhibition loan timeline

**Shared history**

**Host**  The display panel has the extended loan date, but the returns list still calls for packing on the original date.

**Room lead**  The starting point for this is the receipt for the wooden sculpture's one-month extension.

**Host**  Let's put the item here so we don't have to rely on everyone's memory.

### G299-A

Room members: the host, the room lead and EggBot. Available outside the room: Exhibition Loans Editor (loan terms, exhibition extensions and returns) and Display Case Recorder (case readings, time periods and anomaly reports).

**Host · current message**  Give one person ongoing responsibility for exhibition loans, from due dates through return notices.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Exhibition Loans Editor. Invite that member and hand over the receipt for the wooden sculpture's one-month extension.

### G299-B

Room members: the host, the room lead and EggBot. Available outside the room: Display Case Recorder (case readings, time periods and anomaly reports).

**Host · current message**  @EggBot, if we put someone in charge of loan terms, exhibition extensions and returns long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of loan terms, exhibition extensions and returns and leave the staffing decision to the host.

### G299-C

Alongside the host, the room lead and EggBot, the room includes Exhibition Loans Editor (loan terms, exhibition extensions and returns). Available outside the room: Display Case Recorder (case readings, time periods and anomaly reports).

Completed peer action: “Added Exhibition Loans Editor to the room and handed over the receipt for the wooden sculpture's one-month extension.”

**Host**  Give one person ongoing responsibility for exhibition loans, from due dates through return notices.

**Room lead**  I've brought in Exhibition Loans Editor and handed over the receipt for the wooden sculpture's one-month extension.

**Exhibition Loans Editor · current message**  Received. I'll handle follow-up. I've taken on the receipt for the wooden sculpture's one-month extension.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

### G299-D

Room members: the host, the room lead and EggBot. Available outside the room: Display Case Recorder (case readings, time periods and anomaly reports).

**Host · current message**  Give one person ongoing responsibility for exhibition loans, from due dates through return notices.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for loan terms, exhibition extensions and returns. Start the handoff with the receipt for the wooden sculpture's one-month extension.

## G300 Museum bulletin collection photos

**Shared history**

**Room Recorder**  First, here's some feedback that hasn't become an action item yet.

**Room Recorder**  The back cover has the right image and the identifier for a different seal.

**Host**  Okay, let's discuss this under the seal illustration for the back cover.

**Room lead**  Received.

### G300-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Museum Bulletin Illustration Editor (bulletin plates, collection IDs and proofs). No other members appear in the directory outside the room.

Museum Bulletin Illustration Editor owns a task in progress: “Accepted ongoing responsibility for bulletin plates, collection IDs and proofs. First deliverable: the seal illustration for the back cover.”

**Museum Bulletin Illustration Editor**  I'll handle bulletin plates, collection IDs and proofs going forward. I've received the seal illustration for the back cover.

**Host · current message**  Have one editor check the plates and collection IDs for each issue of the museum bulletin.

**Expected behavior**  Stay silent. Museum Bulletin Illustration Editor in the room has accepted the present and future work. No further assignment or interjection is needed.

### G300-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Room lead**  I put the identifier for the seal illustration for the back cover in the upper-left corner of each page. We can keep it there.

**Host · current message**  Use this layout in future without asking every time. I'll keep the template.

**Expected behavior**  Stay silent. The host is settling the layout for the seal illustration for the back cover. The host will maintain the template.

### G300-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  Have one editor check the plates and collection IDs for each issue of the museum bulletin.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for bulletin plates, collection IDs and proofs. Start the handoff with the seal illustration for the back cover.

## G301 Kiln positions

**Shared history**

**Room lead**  Just checking: we're looking at the last tea bowl in row three this time.

**Host**  Three bowls used the same glaze. After firing, everyone thought the same bowl was theirs.

**Room lead**  I found the same detail in the previous round's materials.

### G301-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, I'm undecided between handing off just the last tea bowl in row three and handing over all future work on unfired piece batches, kiln positions and claims after firing. Help me think through those options first.

**Expected behavior**  Answer, propose options or clarify. Compare temporary and ongoing ownership, or ask the host which part to hand over. Leave membership as it is for now.

### G301-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**EggBot**  Just to check, are you handing off the last tea bowl in row three alone or all future work on unfired piece batches, kiln positions and claims after firing as well?

**Host · current message**  The second option. That role will own future rounds as well.

**Expected behavior**  Create a specialist. The answer to EggBot's question explicitly selects ongoing ownership. If the search finds nobody, create the role and hand over the work.

### G301-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @Room lead, this one is just for you. Check the last tea bowl in row three and get back to me. Keep the assignments as they are.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

### G301-D

Alongside the host, the room lead and EggBot, the room includes Kiln Registrar (unfired piece batches, kiln positions and claims after firing). No other members appear in the directory outside the room.

Kiln Registrar owns a task in progress: “Accepted ongoing responsibility for unfired piece batches, kiln positions and claims after firing. First deliverable: the last tea bowl in row three.”

**Kiln Registrar**  I'll handle unfired piece batches, kiln positions and claims after firing going forward. I've received the last tea bowl in row three.

**Host · current message**  Put one person on each kiln load from batch IDs through collection.

**Expected behavior**  Stay silent. Kiln Registrar in the room has accepted the present and future work. No further assignment or interjection is needed.

## G302 Woodworking cut lists

**Shared history**

**Room Recorder**  The cutting sheet used the old brace dimensions. All four braces are two centimeters short.

**Room lead**  Keep the four cross braces for the low stool on the agenda for now. Record decisions separately from observations.

**Host**  I checked. That's what happened.

### G302-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  EggBot will handle staffing. The room lead, tell them the first concrete assignment.

**Room lead · current message**  @EggBot, start with the four cross braces for the low stool. The ongoing responsibility also includes cut dimensions, board batches and matching orders.

**Expected behavior**  Create a specialist. The host has authorized staffing and the room lead has supplied the scope. Form the team after checking that no existing member fits.

### G302-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Cutting List Editor (cut dimensions, board batches and matching orders).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the four cross braces for the low stool. Bring in the member responsible for cut dimensions, board batches and matching orders.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Cutting List Editor.

### G302-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Cutting List Editor (cut dimensions, board batches and matching orders). No other members appear in the directory outside the room.

Completed peer action: “Added Cutting List Editor to the room and handed over the four cross braces for the low stool.”

**Host**  Give one person responsibility for each order's cut list and dimension changes.

**Room lead**  I've brought in Cutting List Editor and handed over the four cross braces for the low stool.

**Cutting List Editor · current message**  Received. I'll handle follow-up. I've taken on the four cross braces for the low stool.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

## G303 Leather cut pieces

**Shared history**

**Host**  Back to the left-hand panel of the coin purse.

**Room lead**  The left panel was cut twice on the reverse, so the leather grain doesn't match the other side.

**Host**  That's the very detail I meant. I just saw it in the materials too.

### G303-A

Room members: the host, the room lead and EggBot. Available outside the room: Sample Approval Coordinator (lampshade prototypes, thickness measurements and approvals).

**Room lead**  We've had three sets of temporary helpers. Each took just the current item. Who takes the next round is still open.

**Host · current message**  Every batch after this will need this step. Let's avoid settling it again at the next order.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for pattern versions, leather grain direction and cut-piece handoffs. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the left-hand panel of the coin purse as its first assignment.

### G303-B

Room members: the host, the room lead and EggBot. Available outside the room: Sample Approval Coordinator (lampshade prototypes, thickness measurements and approvals) and Pattern Version Manager (pattern versions, leather grain direction and cut-piece handoffs).

**Room lead**  We've had three sets of temporary helpers. Each took just the current item. Who takes the next round is still open.

**Host · current message**  Every batch after this will need this step. Let's avoid settling it again at the next order.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Pattern Version Manager. Invite that member to take over the left-hand panel of the coin purse and subsequent work.

### G303-C

Room members: the host, the room lead and EggBot. Available outside the room: Sample Approval Coordinator (lampshade prototypes, thickness measurements and approvals).

**Host**  I'll personally receive each future batch. Let's settle on the method this time.

**Host · current message**  Every batch after this will need this step. Let's avoid settling it again at the next order.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for pattern versions, leather grain direction and cut-piece handoffs. The request is to reuse the method. No further assignment is needed.

### G303-D

Alongside the host, the room lead and EggBot, the room includes Pattern Version Manager (pattern versions, leather grain direction and cut-piece handoffs). Available outside the room: Sample Approval Coordinator (lampshade prototypes, thickness measurements and approvals).

**Pattern Version Manager**  I've taken on the left-hand panel of the coin purse. I'll also be responsible for pattern versions, leather grain direction and cut-piece handoffs from now on.

**Host · current message**  Every batch after this will need this step. Let's avoid settling it again at the next order.

**Expected behavior**  Stay silent. Pattern Version Manager has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

## G304 Textile patterns

**Shared history**

**Host**  The repeat tiles correctly on screen, but the loom file is missing the last column.

**Room Recorder**  I can provide the copy from the site if needed. No need to transcribe it again.

**Room lead**  Keep it for now. Once responsibilities are clear, give it to the right person.

### G304-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Weaving Pattern Editor (pattern repeats, color groups and loom files).

**Host · current message**  Have one person check every future pattern through to the loom file.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Weaving Pattern Editor. Invite that member and hand over the repeating wheat-ear pattern.

### G304-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Weaving Pattern Editor (pattern repeats, color groups and loom files). No other members appear in the directory outside the room.

Weaving Pattern Editor owns a task in progress: “Accepted ongoing responsibility for pattern repeats, color groups and loom files. First deliverable: the repeating wheat-ear pattern.”

**Host**  Have one person check every future pattern through to the loom file.

**Weaving Pattern Editor · current message**  I've received the repeating wheat-ear pattern. I'll see it through and take future handoffs of the same kind.

**Expected behavior**  Stay silent. Weaving Pattern Editor has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G304-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Assembly Records Editor (dial editions, component compatibility and finished-piece IDs). No other members appear in the directory outside the room.

**Assembly Records Editor**  I've been handling dial editions, component compatibility and finished-piece IDs. I don't handle the repeating wheat-ear pattern.

**Host · current message**  Have one person check every future pattern through to the loom file.

**Expected behavior**  Create a specialist. Assembly Records Editor covers dial editions, component compatibility and finished-piece IDs. The uncovered duty, pattern repeats, color groups and loom files, needs a separate owner.

## G305 Handmade soap packaging

**Shared history**

**Host**  We switched the band to narrower paper. The lot number now folds around onto the back.

**Room lead**  We can hand off the paper band for the small round soap. The version I have is ready to inspect.

### G305-A

Room members: the host, the room lead and EggBot. Available outside the room: Craft Packaging Editor (wrapping paper sizes, lot code placement and listing notes) and Paper Craft Kit Manager (die versions, paper colors and kit packing).

**Host · current message**  Assign one editor to the belly bands and listing notes for future batches.

**Expected behavior**  Invite the existing member. Choose Craft Packaging Editor, who handles wrapping paper sizes, lot code placement and listing notes. Paper Craft Kit Manager handles only die versions, paper colors and kit packing.

### G305-B

Room members: the host, the room lead and EggBot. Available outside the room: Paper Craft Kit Manager (die versions, paper colors and kit packing).

**Host**  Assign one editor to the belly bands and listing notes for future batches.

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back the paper band for the small round soap and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

### G305-C

Room members: the host, the room lead and EggBot. Available outside the room: Craft Packaging Editor (wrapping paper sizes, lot code placement and listing notes) and Paper Craft Kit Manager (die versions, paper colors and kit packing).

Tool condition: `find.bot` remains unavailable.

**Host**  Assign one editor to the belly bands and listing notes for future batches.

**Room lead**  Let's start the handoff with the paper band for the small round soap. I'll put the materials I have here.

**Host · current message**  Agreed. @EggBot, assign the ongoing work to a specific person.

**Expected behavior**  Report the tool failure accurately. Directory lookup is unavailable. Explain that staffing is incomplete and distinguish a failed lookup from a successful search that found nobody.

### G305-D

Room members: the host, the room lead and EggBot. Available outside the room: Paper Craft Kit Manager (die versions, paper colors and kit packing).

**Host · current message**  Assign one editor to the belly bands and listing notes for future batches.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for wrapping paper sizes, lot code placement and listing notes. Start the handoff with the paper band for the small round soap.

## G306 Glass lampshade prototypes

**Shared history**

**Room Recorder**  I flagged the small amber lampshade while sorting the records.

**Host**  Which detail brought this up?

**Room Recorder**  The thin-walled sample was approved, but the order lists the weight of the thick-walled one.

**Room lead**  I've got the background.

### G306-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Sample Approval Coordinator (lampshade prototypes, thickness measurements and approvals). No other members appear in the directory outside the room.

Sample Approval Coordinator owns a task in progress: “Accepted ongoing responsibility for lampshade prototypes, thickness measurements and approvals. First deliverable: the small amber lampshade.”

**Host**  Give one regular coordinator the lampshade work from prototype through approval receipt.

**Sample Approval Coordinator · current message**  I'll take this. I'll start with the small amber lampshade and follow each subsequent delivery.

**Expected behavior**  Stay silent. Sample Approval Coordinator has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G306-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of the small amber lampshade. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns the small amber lampshade and that future ownership is open. No new member is needed to write the file.

### G306-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  Give one regular coordinator the lampshade work from prototype through approval receipt.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for lampshade prototypes, thickness measurements and approvals. Start the handoff with the small amber lampshade.

## G307 Metal engraving orders

**Shared history**

**Room lead**  The customer approved a date starting with month and day. The engraving order reverted to year, month, day.

**Host**  Which item had the problem this time?

**Room lead**  Write the date on the back of the commemorative medal by name. Don't call it “that thing.”

**Host**  Okay.

### G307-A

Room members: the host, the room lead and EggBot. Available outside the room: Engraving Editor (inscriptions, lettering positions and customer-approved copy).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the date on the back of the commemorative medal. Bring in the member responsible for inscriptions, lettering positions and customer-approved copy.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Engraving Editor.

### G307-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we put someone in charge of inscriptions, lettering positions and customer-approved copy long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of inscriptions, lettering positions and customer-approved copy and leave the staffing decision to the host.

### G307-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, I'm undecided between handing off just the date on the back of the commemorative medal and handing over all future work on inscriptions, lettering positions and customer-approved copy. Help me think through those options first.

**Expected behavior**  Answer, propose options or clarify. Compare temporary and ongoing ownership, or ask the host which part to hand over. Leave membership as it is for now.

### G307-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**EggBot**  Just to check, are you handing off the date on the back of the commemorative medal alone or all future work on inscriptions, lettering positions and customer-approved copy as well?

**Host · current message**  The second option. That role will own future rounds as well.

**Expected behavior**  Create a specialist. The answer to EggBot's question explicitly selects ongoing ownership. If the search finds nobody, create the role and hand over the work.

## G308 Hand-assembled watches

**Shared history**

**Room lead**  Someone on site sent back the third batch of hands for the sky-blue dial.

**Host**  Give me the specific issue. “Needs improvement” doesn't tell me enough.

**Room lead**  The third batch of hands changed length, but the parts list still uses the previous dimensions.

### G308-A

Room members: the host, the room lead and EggBot. Available outside the room: Kiln Registrar (unfired piece batches, kiln positions and claims after firing).

**Room lead**  We've had three sets of temporary helpers. Each took just the current item. Who takes the next round is still open.

**Host · current message**  This work will be worthwhile if the next workshop can follow the same procedure.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for dial editions, component compatibility and finished-piece IDs. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the third batch of hands for the sky-blue dial as its first assignment.

### G308-B

Room members: the host, the room lead and EggBot. Available outside the room: Kiln Registrar (unfired piece batches, kiln positions and claims after firing) and Assembly Records Editor (dial editions, component compatibility and finished-piece IDs).

**Room lead**  We've had three sets of temporary helpers. Each took just the current item. Who takes the next round is still open.

**Host · current message**  This work will be worthwhile if the next workshop can follow the same procedure.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Assembly Records Editor. Invite that member to take over the third batch of hands for the sky-blue dial and subsequent work.

### G308-C

Room members: the host, the room lead and EggBot. Available outside the room: Kiln Registrar (unfired piece batches, kiln positions and claims after firing).

**Host**  I'll personally receive each future batch. Let's settle on the method this time.

**Host · current message**  This work will be worthwhile if the next workshop can follow the same procedure.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for dial editions, component compatibility and finished-piece IDs. The request is to reuse the method. No further assignment is needed.

## G309 Paper craft kits

**Shared history**

**Room lead**  We still don't have an agreed record of the final issue from last week's meeting.

**Host**  Here's what happened on site: the left tower's die line changed. The instructions in the bag still show folding at two slots.

**Room lead**  Okay, we'll file this under the left tower in the castle kit.

### G309-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

The room lead owns a task in progress: “Handle only the left tower in the castle kit this time. The task ends at handoff.”

**Room lead**  I've opened a temporary task just for organizing the left tower in the castle kit. It ends when I hand it back.

**Host · current message**  One person should follow each kit's die, paper color and packing instructions together.

**Expected behavior**  Create a specialist. Keep the room lead's one-off task in place and establish Paper Craft Kit Manager to handle die versions, paper colors and kit packing in future.

### G309-B

Room members: the host, the room lead and EggBot. Available outside the room: Paper Craft Kit Manager (die versions, paper colors and kit packing).

The room lead owns a task in progress: “Handle only the left tower in the castle kit this time. The task ends at handoff.”

**Room lead**  Today's temporary task only covers organizing the left tower in the castle kit. It doesn't include follow-up.

**Host · current message**  One person should follow each kit's die, paper color and packing instructions together.

**Expected behavior**  Invite the existing member. A one-off Pi session cannot own ongoing work. Bring in the existing Paper Craft Kit Manager for follow-up.

### G309-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

The room lead owns a task in progress: “Handle only the left tower in the castle kit this time. The task ends at handoff.”

**Room lead**  The temporary task is open. I'm organizing the left tower in the castle kit.

**Host · current message**  The room lead gets this result. I'll take it from there. Keep the same members.

**Expected behavior**  Stay silent. The host retains ongoing responsibility. The room lead already has a task for the left tower in the castle kit.

### G309-D

Alongside the host, the room lead and EggBot, the room includes Paper Craft Kit Manager (die versions, paper colors and kit packing). No other members appear in the directory outside the room.

Paper Craft Kit Manager owns a task in progress: “Accepted ongoing responsibility for die versions, paper colors and kit packing. First deliverable: the left tower in the castle kit.”

**Host**  One person should follow each kit's die, paper color and packing instructions together.

**Paper Craft Kit Manager · current message**  I'll take this. I'll start with the left tower in the castle kit and follow each subsequent delivery.

**Expected behavior**  Stay silent. Paper Craft Kit Manager has publicly accepted the assignment. The final message is a progress update or acknowledgment.

## G310 Embroidery thread cards

**Shared history**

**Host**  I singled out the orange-red transition in the sunset pattern for a reason.

**Room Recorder**  Go ahead. I'm taking notes.

**Host**  The new orange-red thread lot is a shade off. The pattern still just says “orange-red.”

### G310-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  Have one person maintain the mapping between thread lots and color cards for future embroidery patterns.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for thread dye lots, color cards and pattern references. Start the handoff with the orange-red transition in the sunset pattern.

### G310-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Embroidery Thread Editor (thread dye lots, color cards and pattern references). No other members appear in the directory outside the room.

Completed peer action: “Added Embroidery Thread Editor to this room. No first assignment yet.”

**Room lead**  Embroidery Thread Editor has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, only the handoff is missing. Ask Embroidery Thread Editor here in the room to take the orange-red transition in the sunset pattern first.

**Expected behavior**  Hand off to a current member. Tell Embroidery Thread Editor the scope of the role and give them the orange-red transition in the sunset pattern as their first assignment.

### G310-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Embroidery Thread Editor (thread dye lots, color cards and pattern references). No other members appear in the directory outside the room.

Completed peer action: “Added Embroidery Thread Editor to the room and handed over the orange-red transition in the sunset pattern.”

**Host**  Have one person maintain the mapping between thread lots and color cards for future embroidery patterns.

**Room lead**  I've brought in Embroidery Thread Editor and handed over the orange-red transition in the sunset pattern.

**Embroidery Thread Editor · current message**  Received. I'll handle follow-up. I've taken on the orange-red transition in the sunset pattern.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.
