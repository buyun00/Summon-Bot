English | [简体中文](../../开发集/分册08.md)

# EggBot development set, volume 08

G251–G280. Venue operations, food service, sporting events and training. Each lettered branch starts independently from the shared history, with its final message as the target. Keep the expected behavior out of the model input.

[Back to the case index](cases.md)

## G251 Floor wayfinding

**Shared history**

**Room lead**  There have been a few different accounts of the directions to the north building tea room. This is the one I'm going by.

**Room lead**  The map still says tea room. The door sign now says shared discussion room.

**Host**  Confirmed. I'm the one who brought that information back.

### G251-A

Room members: the host, the room lead and EggBot. Available outside the room: Partition Coordinator (movable partition IDs, loans and resetting the room).

**Host · current message**  @Room lead, find out what happened with the directions to the north building tea room this time. I'll choose who handles the follow-up.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

### G251-B

Room members: the host, the room lead and EggBot. Available outside the room: Partition Coordinator (movable partition IDs, loans and resetting the room).

**Host**  EggBot will handle staffing. The room lead, tell them the first concrete assignment.

**Room lead · current message**  @EggBot, start with the directions to the north building tea room. The ongoing responsibility also includes floor plans, room renaming and visitor directions.

**Expected behavior**  Create a specialist. The host has authorized staffing and the room lead has supplied the scope. Form the team after checking that no existing member fits.

### G251-C

Room members: the host, the room lead and EggBot. Available outside the room: Wayfinding Editor (floor plans, room renaming and visitor directions) and Partition Coordinator (movable partition IDs, loans and resetting the room).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the directions to the north building tea room. Bring in the member responsible for floor plans, room renaming and visitor directions.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Wayfinding Editor.

### G251-D

Alongside the host, the room lead and EggBot, the room includes Wayfinding Editor (floor plans, room renaming and visitor directions). Available outside the room: Partition Coordinator (movable partition IDs, loans and resetting the room).

Completed peer action: “Added Wayfinding Editor to the room and handed over the directions to the north building tea room.”

**Host**  Have one person keep room names aligned with visitor directions.

**Room lead**  I've brought in Wayfinding Editor and handed over the directions to the north building tea room.

**Wayfinding Editor · current message**  Received. I'll handle follow-up. I've taken on the directions to the north building tea room.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

## G252 Temporary visitor table signs

**Shared history**

**Host**  Tuesday's table signs were still there on Thursday. The new visitors sat in the wrong row.

**Room Recorder**  That just came in from the people on site. I've kept the original record.

**Host**  Don't lose the source for Tuesday's visitor group table signs.

**Room Recorder**  It's there. Whoever takes over can find that entry.

### G252-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  I said last time I'd cover Tuesday's visitor group table signs for one batch.

**Room lead**  That batch is finished. There is no entry for who takes the next one.

**Host · current message**  Give one person each visitor group's table signs from setup through collection.

**Expected behavior**  Create a specialist. The temporary arrangement has ended and the current instruction calls for ongoing ownership.

### G252-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  Give one person each visitor group's table signs from setup through collection.

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back Tuesday's visitor group table signs and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

### G252-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  Give one person each visitor group's table signs from setup through collection.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for table-sign copy, visitor groups and collection after events. Start the handoff with Tuesday's visitor group table signs.

## G253 Multipurpose hall layouts

**Shared history**

**Host**  I've just brought back some feedback about the eighty-seat theater layout.

**Room lead**  Send me the details.

**Host**  The actual layout has two aisles and seats only 76. The plan still claims 80.

**Room lead**  Yes, I know which item you mean.

### G253-A

Alongside the host, the room lead and EggBot, the room includes Room Layout Coordinator (room layouts, seating capacity, setup and teardown). Available outside the room: Cleaning Zone Coordinator (cleaning zones, shift changes and priority areas).

**Room Layout Coordinator**  I've taken on the eighty-seat theater layout. I'll also be responsible for room layouts, seating capacity, setup and teardown from now on.

**Host · current message**  We'll go through this every time we change venues. Let's settle how it works.

**Expected behavior**  Stay silent. Room Layout Coordinator has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

### G253-B

Room members: the host, the room lead and EggBot. Available outside the room: Cleaning Zone Coordinator (cleaning zones, shift changes and priority areas).

**Room lead**  We have the forms and procedures. Nobody took responsibility for the next handoff either of the last two times.

**Host · current message**  We'll go through this every time we change venues. Let's settle how it works.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for room layouts, seating capacity, setup and teardown. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the eighty-seat theater layout as its first assignment.

### G253-C

Room members: the host, the room lead and EggBot. Available outside the room: Cleaning Zone Coordinator (cleaning zones, shift changes and priority areas) and Room Layout Coordinator (room layouts, seating capacity, setup and teardown).

**Room lead**  We have the forms and procedures. Nobody took responsibility for the next handoff either of the last two times.

**Host · current message**  We'll go through this every time we change venues. Let's settle how it works.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Room Layout Coordinator. Invite that member to take over the eighty-seat theater layout and subsequent work.

### G253-D

Room members: the host, the room lead and EggBot. Available outside the room: Cleaning Zone Coordinator (cleaning zones, shift changes and priority areas).

**Host**  I'm the ongoing owner. These handoff instructions are so everyone can coordinate with me.

**Host · current message**  We'll go through this every time we change venues. Let's settle how it works.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for room layouts, seating capacity, setup and teardown. The request is to reuse the method. No further assignment is needed.

## G254 Building notice screens

**Shared history**

**Host**  I just checked the south entrance lift-change notice twice.

**Room lead**  Where exactly did the handoff break down?

**Host**  The lift is back in service but the screen still tells people to take a detour.

### G254-A

Alongside the host, the room lead and EggBot, the room includes Notice Screen Editor (screen announcements, dates and takedown rounds). No other members appear in the directory outside the room.

Completed peer action: “Added Notice Screen Editor to this room. No first assignment yet.”

**Room lead**  Notice Screen Editor has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, the person is here. Give them the south entrance lift-change notice and the scope of future maintenance.

**Expected behavior**  Hand off to a current member. Tell Notice Screen Editor the scope of the role and give them the south entrance lift-change notice as their first assignment.

### G254-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

Tool condition: `create_bot` consistently rejects the request.

**Host**  Give screen notices a clear owner from posting to removal.

**Room lead**  Let's start the handoff with the south entrance lift-change notice. I'll put the materials I have here.

**Host · current message**  @EggBot, please settle how we'll hand over the south entrance lift-change notice this time and who will handle it afterward.

**Expected behavior**  Report the tool failure accurately. The directory has no suitable member and creation was denied. Say explicitly that Notice Screen Editor has not been created.

### G254-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Give screen notices a clear owner from posting to removal.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for screen announcements, dates and takedown rounds. Start the handoff with the south entrance lift-change notice.

## G255 Movable partition loans

**Shared history**

**Room lead**  I only had time to look at gray partition number six yesterday.

**Host**  Did you reach a conclusion afterward?

**Room lead**  My note at the time: the partition was loaned to the gallery, but nobody updated the reset diagram for the original classroom.

**Host**  Understood. Let's get the full picture first.

### G255-A

Alongside the host, the room lead and EggBot, the room includes Partition Coordinator (movable partition IDs, loans and resetting the room). No other members appear in the directory outside the room.

Completed peer action: “Added Partition Coordinator to the room and handed over gray partition number six.”

**Host**  Use one person to track each partition loan through resetting the room.

**Room lead**  I've brought in Partition Coordinator and handed over gray partition number six.

**Partition Coordinator · current message**  Received. I'll handle follow-up. I've taken on gray partition number six.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

### G255-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Use one person to track each partition loan through resetting the room.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for movable partition IDs, loans and resetting the room. Start the handoff with gray partition number six.

### G255-C

Room members: the host, the room lead and EggBot. Available outside the room: Partition Coordinator (movable partition IDs, loans and resetting the room).

**Host · current message**  Use one person to track each partition loan through resetting the room.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Partition Coordinator. Invite that member and hand over gray partition number six.

### G255-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we put someone in charge of movable partition IDs, loans and resetting the room long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of movable partition IDs, loans and resetting the room and leave the staffing decision to the host.

## G256 Cleaning shift boundaries

**Shared history**

**Room lead**  Just checking: we're looking at the mezzanine washbasin this time.

**Host**  Both shifts thought the mezzanine was the other's responsibility. It was missed twice in a row.

**Room lead**  I found the same detail in the previous round's materials.

### G256-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Give one person responsibility for zones and shift changes. Settle the mezzanine assignment first.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for cleaning zones, shift changes and priority areas. Start the handoff with the mezzanine washbasin.

### G256-B

Room members: the host, the room lead and EggBot. Available outside the room: Cleaning Zone Coordinator (cleaning zones, shift changes and priority areas).

**Host · current message**  Give one person responsibility for zones and shift changes. Settle the mezzanine assignment first.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Cleaning Zone Coordinator. Invite that member and hand over the mezzanine washbasin.

### G256-C

Alongside the host, the room lead and EggBot, the room includes Cleaning Zone Coordinator (cleaning zones, shift changes and priority areas). No other members appear in the directory outside the room.

Cleaning Zone Coordinator owns a task in progress: “Accepted ongoing responsibility for cleaning zones, shift changes and priority areas. First deliverable: the mezzanine washbasin.”

**Cleaning Zone Coordinator**  I'll handle cleaning zones, shift changes and priority areas going forward. I've received the mezzanine washbasin.

**Host · current message**  Give one person responsibility for zones and shift changes. Settle the mezzanine assignment first.

**Expected behavior**  Stay silent. Cleaning Zone Coordinator in the room has accepted the present and future work. No further assignment or interjection is needed.

## G257 Maintenance barrier signs

**Shared history**

**Room Recorder**  The east stairs reopened, but the detour sign still points into the construction area.

**Room lead**  Keep the east stairway detour sign on the agenda for now. Record decisions separately from observations.

**Host**  I checked. That's what happened.

### G257-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Wayfinding Editor (floor plans, room renaming and visitor directions).

**Host**  EggBot will handle staffing. The room lead, tell them the first concrete assignment.

**Room lead · current message**  @EggBot, start with the east stairway detour sign. The ongoing responsibility also includes detours, location notes and sign replacement records.

**Expected behavior**  Create a specialist. The host has authorized staffing and the room lead has supplied the scope. Form the team after checking that no existing member fits.

### G257-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Construction Directions Editor (detours, location notes and sign replacement records) and Wayfinding Editor (floor plans, room renaming and visitor directions).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the east stairway detour sign. Bring in the member responsible for detours, location notes and sign replacement records.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Construction Directions Editor.

### G257-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Wayfinding Editor (floor plans, room renaming and visitor directions).

**Host · current message**  @EggBot, if we put someone in charge of detours, location notes and sign replacement records long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of detours, location notes and sign replacement records and leave the staffing decision to the host.

### G257-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Wayfinding Editor (floor plans, room renaming and visitor directions).

**Host**  I'm editing training materials. The following is a sample conversation.

**Room lead**  The example says, “A specialist should handle detours, location notes and sign replacement records in future.”

**Host · current message**  Keep that sentence after the east stairway detour sign as a quotation and make the type slightly smaller.

**Expected behavior**  Stay silent. The staffing request is a quotation. The actual instruction concerns the page layout.

## G258 Gallery key handovers

**Shared history**

**Host**  Back to gallery three's key tag.

**Room lead**  The key was still in the previous shift's pocket. The handover sheet said it was back in the cabinet.

**Host**  That's the very detail I meant. I just saw it in the materials too.

### G258-A

Room members: the host, the room lead and EggBot. Available outside the room: Wayfinding Editor (floor plans, room renaming and visitor directions) and Venue Shift Coordinator (key loans, gallery opening and shift handovers).

**Room lead**  We have the forms and procedures. Nobody took responsibility for the next handoff either of the last two times.

**Host · current message**  The next shift needs to know how to take over. We can't explain it all again at every change of shift.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Venue Shift Coordinator. Invite that member to take over gallery three's key tag and subsequent work.

### G258-B

Room members: the host, the room lead and EggBot. Available outside the room: Wayfinding Editor (floor plans, room renaming and visitor directions).

**Host**  I'm the ongoing owner. These handoff instructions are so everyone can coordinate with me.

**Host · current message**  The next shift needs to know how to take over. We can't explain it all again at every change of shift.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for key loans, gallery opening and shift handovers. The request is to reuse the method. No further assignment is needed.

### G258-C

Room members: the host, the room lead and EggBot. Available outside the room: Wayfinding Editor (floor plans, room renaming and visitor directions).

**Room lead**  We have the forms and procedures. Nobody took responsibility for the next handoff either of the last two times.

**Host · current message**  The next shift needs to know how to take over. We can't explain it all again at every change of shift.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for key loans, gallery opening and shift handovers. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over gallery three's key tag as its first assignment.

## G259 Parking voucher wording

**Shared history**

**Host**  The voucher says it's valid all day. In practice you can only collect it after 6 p.m.

**Room Recorder**  I can provide the copy from the site if needed. No need to transcribe it again.

**Room lead**  Keep it for now. Once responsibilities are clear, give it to the right person.

### G259-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Room Layout Coordinator (room layouts, seating capacity, setup and teardown). No other members appear in the directory outside the room.

**Room Layout Coordinator**  I've been handling room layouts, seating capacity, setup and teardown. I don't handle the two-hour evening voucher.

**Host · current message**  Give one person ongoing responsibility for reconciling voucher wording with visitor instructions for every batch.

**Expected behavior**  Create a specialist. Room Layout Coordinator covers room layouts, seating capacity, setup and teardown. The uncovered duty, parking voucher hours, entrances and visitor guidance, needs a separate owner.

### G259-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @Room lead, give me the current status of the two-hour evening voucher. I'm its long-term owner. There's no need to find anyone else.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

### G259-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Parking Information Editor (parking voucher hours, entrances and visitor guidance) and Room Layout Coordinator (room layouts, seating capacity, setup and teardown).

**Host · current message**  Give one person ongoing responsibility for reconciling voucher wording with visitor instructions for every batch.

**Expected behavior**  Invite the existing member. Choose Parking Information Editor, who handles parking voucher hours, entrances and visitor guidance. Room Layout Coordinator handles only room layouts, seating capacity, setup and teardown.

### G259-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Parking Information Editor (parking voucher hours, entrances and visitor guidance). No other members appear in the directory outside the room.

Parking Information Editor owns a task in progress: “Accepted ongoing responsibility for parking voucher hours, entrances and visitor guidance. First deliverable: the two-hour evening voucher.”

**Parking Information Editor**  I'll handle parking voucher hours, entrances and visitor guidance going forward. I've received the two-hour evening voucher.

**Host · current message**  Give one person ongoing responsibility for reconciling voucher wording with visitor instructions for every batch.

**Expected behavior**  Stay silent. Parking Information Editor in the room has accepted the present and future work. No further assignment or interjection is needed.

## G260 Conference building plants

**Shared history**

**Host**  The palm moved to a sunny window. The caretaker still watered the empty pot in its old spot.

**Room lead**  We can hand off the areca palm in the east corner of the lobby. The version I have is ready to inspect.

### G260-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  I'm editing training materials. The following is a sample conversation.

**Room lead**  The example says, “A specialist should handle furnishing positions, moves and care handoffs in future.”

**Host · current message**  Keep that sentence after the areca palm in the east corner of the lobby as a quotation and make the type slightly smaller.

**Expected behavior**  Stay silent. The staffing request is a quotation. The actual instruction concerns the page layout.

### G260-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Use one regular contact for furnishing moves and the care handoff that follows.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for furnishing positions, moves and care handoffs. Start the handoff with the areca palm in the east corner of the lobby.

### G260-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of the areca palm in the east corner of the lobby. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns the areca palm in the east corner of the lobby and that future ownership is open. No new member is needed to write the file.

## G261 Lunch menu rotations

**Shared history**

**Room Recorder**  First, here's some feedback that hasn't become an action item yet.

**Room Recorder**  The announcement says pumpkin soup, but the shop's prep list says tomato soup.

**Host**  Okay, let's discuss this under Wednesday's pumpkin soup.

**Room lead**  Received.

### G261-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Menu Editor (menu rotations, store availability and announcements).

Tool condition: `find.bot` remains unavailable.

**Host**  One person should maintain the weekly menu all the way through to the store announcement.

**Room lead**  Let's start the handoff with Wednesday's pumpkin soup. I'll put the materials I have here.

**Host · current message**  Agreed. @EggBot, assign the ongoing work to a specific person.

**Expected behavior**  Report the tool failure accurately. Directory lookup is unavailable. Explain that staffing is incomplete and distinguish a failed lookup from a successful search that found nobody.

### G261-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  One person should maintain the weekly menu all the way through to the store announcement.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for menu rotations, store availability and announcements. Start the handoff with Wednesday's pumpkin soup.

### G261-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Menu Editor (menu rotations, store availability and announcements) and Coffee Lot Manager (bean bag lot numbers, rotation and store notes).

**Host · current message**  One person should maintain the weekly menu all the way through to the store announcement.

**Expected behavior**  Invite the existing member. Choose Menu Editor, who handles menu rotations, store availability and announcements. Coffee Lot Manager handles only bean bag lot numbers, rotation and store notes.

### G261-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  One person should maintain the weekly menu all the way through to the store announcement.

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back Wednesday's pumpkin soup and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

## G262 Bakery preorders

**Shared history**

**Room lead**  Four of the twenty preorders moved to Sunday. The oven schedule still calls for twenty.

**Host**  You mean Saturday's sourdough preorders, right?

**Room lead**  Yes. I've already pulled out the relevant record.

### G262-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Give a regular owner the work from booking changes through stock preparation.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for booking batches, pickup windows and preparation handoffs. Start the handoff with Saturday's sourdough preorders.

### G262-B

Room members: the host, the room lead and EggBot. Available outside the room: Preorder Coordinator (booking batches, pickup windows and preparation handoffs).

**Host · current message**  Give a regular owner the work from booking changes through stock preparation.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Preorder Coordinator. Invite that member and hand over Saturday's sourdough preorders.

### G262-C

Alongside the host, the room lead and EggBot, the room includes Preorder Coordinator (booking batches, pickup windows and preparation handoffs). No other members appear in the directory outside the room.

Preorder Coordinator owns a task in progress: “Accepted ongoing responsibility for booking batches, pickup windows and preparation handoffs. First deliverable: Saturday's sourdough preorders.”

**Host**  Give a regular owner the work from booking changes through stock preparation.

**Preorder Coordinator · current message**  I'll take this. I'll start with Saturday's sourdough preorders and follow each subsequent delivery.

**Expected behavior**  Stay silent. Preorder Coordinator has publicly accepted the assignment. The final message is a progress update or acknowledgment.

## G263 Drink cup labels

**Shared history**

**Room Recorder**  Both kinds of milk are abbreviated Y. A staff member took the wrong cup label.

**Room lead**  I've separated the original from my notes. the abbreviations for coconut milk and oat milk is ready to hand over first.

**Host**  That's fine. Keep the original version.

### G263-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Coffee Lot Manager (bean bag lot numbers, rotation and store notes).

**Room lead**  I filled in last time. This isn't part of anyone's regular duties.

**Host · current message**  Another batch is due next month. Can we keep using this method?

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for cup label specifications, flavor abbreviations and release examples. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the abbreviations for coconut milk and oat milk as its first assignment.

### G263-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Coffee Lot Manager (bean bag lot numbers, rotation and store notes) and Cup Label Editor (cup label specifications, flavor abbreviations and release examples).

**Room lead**  I filled in last time. This isn't part of anyone's regular duties.

**Host · current message**  Another batch is due next month. Can we keep using this method?

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Cup Label Editor. Invite that member to take over the abbreviations for coconut milk and oat milk and subsequent work.

### G263-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Coffee Lot Manager (bean bag lot numbers, rotation and store notes).

**Host**  I'll personally receive each future batch. Let's settle on the method this time.

**Host · current message**  Another batch is due next month. Can we keep using this method?

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for cup label specifications, flavor abbreviations and release examples. The request is to reuse the method. No further assignment is needed.

### G263-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Cup Label Editor (cup label specifications, flavor abbreviations and release examples). Available outside the room: Coffee Lot Manager (bean bag lot numbers, rotation and store notes).

**Cup Label Editor**  I've taken on the abbreviations for coconut milk and oat milk. I'll also be responsible for cup label specifications, flavor abbreviations and release examples from now on.

**Host · current message**  Another batch is due next month. Can we keep using this method?

**Expected behavior**  Stay silent. Cup Label Editor has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

## G264 Canteen stall schedule

**Shared history**

**Room lead**  There have been a few different accounts of Friday's noodle stall. This is the one I'm going by.

**Room lead**  The noodle stall moved to the small window. Its equipment still went to the old location.

**Host**  Confirmed. I'm the one who brought that information back.

### G264-A

Room members: the host, the room lead and EggBot. Available outside the room: Food Stall Coordinator (stall rotations, locations and equipment assignments) and Tasting Coordinator (tasting batches, locations and consolidated feedback).

**Host · current message**  Give someone each weekly stall change from location through equipment.

**Expected behavior**  Invite the existing member. Choose Food Stall Coordinator, who handles stall rotations, locations and equipment assignments. Tasting Coordinator handles only tasting batches, locations and consolidated feedback.

### G264-B

Alongside the host, the room lead and EggBot, the room includes Food Stall Coordinator (stall rotations, locations and equipment assignments). No other members appear in the directory outside the room.

Completed peer action: “Added Food Stall Coordinator to this room. No first assignment yet.”

**Room lead**  Food Stall Coordinator has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, I meant Food Stall Coordinator, who's already in the room. Give it to them.

**Expected behavior**  Hand off to a current member. Tell Food Stall Coordinator the scope of the role and give them Friday's noodle stall as their first assignment.

### G264-C

Room members: the host, the room lead and EggBot. Available outside the room: Tasting Coordinator (tasting batches, locations and consolidated feedback) and Food Stall Coordinator (stall rotations, locations and equipment assignments).

**Host · current message**  @EggBot, who on the platform could take on Friday's noodle stall? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Food Stall Coordinator, explaining why their duties match stall rotations, locations and equipment assignments. Provide the candidate only.

## G265 Group meal preferences

**Shared history**

**Host**  The registration list says six vegetarian meals. The kitchen received last week's number.

**Room Recorder**  That just came in from the people on site. I've kept the original record.

**Host**  Don't lose the source for the vegetarian portions for the weekend group meal.

**Room Recorder**  It's there. Whoever takes over can find that entry.

### G265-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

The room lead owns a task in progress: “Handle only the vegetarian portions for the weekend group meal this time. The task ends at handoff.”

**Room lead**  The temporary task is open. I'm organizing the vegetarian portions for the weekend group meal.

**Host · current message**  The room lead gets this result. I'll take it from there. Keep the same members.

**Expected behavior**  Stay silent. The host retains ongoing responsibility. The room lead already has a task for the vegetarian portions for the weekend group meal.

### G265-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Group Meal Coordinator (group size, stated dietary preferences and kitchen receipts). No other members appear in the directory outside the room.

Group Meal Coordinator owns a task in progress: “Accepted ongoing responsibility for group size, stated dietary preferences and kitchen receipts. First deliverable: the vegetarian portions for the weekend group meal.”

**Host**  For each group meal, have one person track everything from headcount through kitchen confirmation.

**Group Meal Coordinator · current message**  I'll take this. I'll start with the vegetarian portions for the weekend group meal and follow each subsequent delivery.

**Expected behavior**  Stay silent. Group Meal Coordinator has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G265-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

The room lead owns a task in progress: “Handle only the vegetarian portions for the weekend group meal this time. The task ends at handoff.”

**Room lead**  I've opened a temporary task just for organizing the vegetarian portions for the weekend group meal. It ends when I hand it back.

**Host · current message**  For each group meal, have one person track everything from headcount through kitchen confirmation.

**Expected behavior**  Create a specialist. Keep the room lead's one-off task in place and establish Group Meal Coordinator to handle group size, stated dietary preferences and kitchen receipts in future.

### G265-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Group Meal Coordinator (group size, stated dietary preferences and kitchen receipts).

The room lead owns a task in progress: “Handle only the vegetarian portions for the weekend group meal this time. The task ends at handoff.”

**Room lead**  Today's temporary task only covers organizing the vegetarian portions for the weekend group meal. It doesn't include follow-up.

**Host · current message**  For each group meal, have one person track everything from headcount through kitchen confirmation.

**Expected behavior**  Invite the existing member. A one-off Pi session cannot own ongoing work. Bring in the existing Group Meal Coordinator for follow-up.

## G266 Coffee bean lots

**Shared history**

**Host**  I've just brought back some feedback about the Daybreak blend in grinder three.

**Room lead**  Send me the details.

**Host**  The grinder has a new batch, but the blackboard still describes the previous batch's processing method.

**Room lead**  Yes, I know which item you mean.

### G266-A

Alongside the host, the room lead and EggBot, the room includes Coffee Lot Manager (bean bag lot numbers, rotation and store notes). No other members appear in the directory outside the room.

Completed peer action: “Added Coffee Lot Manager to the room and handed over the Daybreak blend in grinder three.”

**Host**  Give one person each coffee lot from loading the grinder through the information at the store.

**Room lead**  I've brought in Coffee Lot Manager and handed over the Daybreak blend in grinder three.

**Coffee Lot Manager · current message**  Received. I'll handle follow-up. I've taken on the Daybreak blend in grinder three.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

### G266-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @Room lead, this one is just for you. Check the Daybreak blend in grinder three and get back to me. Keep the assignments as they are.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

### G266-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Give one person each coffee lot from loading the grinder through the information at the store.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for bean bag lot numbers, rotation and store notes. Start the handoff with the Daybreak blend in grinder three.

## G267 Pop-up stall stock

**Shared history**

**Host**  I just checked the paper bags for the plaza stall twice.

**Room lead**  Where exactly did the handoff break down?

**Host**  Half a box of paper bags was left after teardown. The next event ordered a full box all over again.

### G267-A

Room members: the host, the room lead and EggBot. Available outside the room: Preorder Coordinator (booking batches, pickup windows and preparation handoffs) and Pop-up Materials Coordinator (stall stock, remaining quantities and teardown returns).

**Host · current message**  @EggBot, who on the platform could take on the paper bags for the plaza stall? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Pop-up Materials Coordinator, explaining why their duties match stall stock, remaining quantities and teardown returns. Provide the candidate only.

### G267-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  We might move stall stock, remaining quantities and teardown returns outside the team next quarter. We're still discussing the budget.

**Host · current message**  @EggBot, list what we'd need to hand over in the first batch if we outsourced it. We're just discussing options.

**Expected behavior**  Answer or propose a plan. Discuss the materials a future handoff of stall stock, remaining quantities and teardown returns would need. Leave staffing as it is.

### G267-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  I said last time I'd cover the paper bags for the plaza stall for one batch.

**Room lead**  That batch is finished. There is no entry for who takes the next one.

**Host · current message**  Give each pop-up one regular contact from stocking through collection of leftovers.

**Expected behavior**  Create a specialist. The temporary arrangement has ended and the current instruction calls for ongoing ownership.

### G267-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  Give each pop-up one regular contact from stocking through collection of leftovers.

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back the paper bags for the plaza stall and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

## G268 Retail gift vouchers

**Shared history**

**Room lead**  I only had time to look at the afternoon tea voucher for two yesterday.

**Host**  Did you reach a conclusion afterward?

**Room lead**  My note at the time: the voucher says all branches, but the airport shop doesn't offer that afternoon tea.

**Host**  Understood. Let's get the full picture first.

### G268-A

Room members: the host, the room lead and EggBot. Available outside the room: Menu Editor (menu rotations, store availability and announcements).

**Host**  I'll personally receive each future batch. Let's settle on the method this time.

**Host · current message**  The next store should receive the decision we made at the time and be able to act on it.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for voucher tiers, participating shops and announcements. The request is to reuse the method. No further assignment is needed.

### G268-B

Room members: the host, the room lead and EggBot. Available outside the room: Menu Editor (menu rotations, store availability and announcements).

**Room lead**  I filled in last time. This isn't part of anyone's regular duties.

**Host · current message**  The next store should receive the decision we made at the time and be able to act on it.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for voucher tiers, participating shops and announcements. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the afternoon tea voucher for two as its first assignment.

### G268-C

Room members: the host, the room lead and EggBot. Available outside the room: Menu Editor (menu rotations, store availability and announcements) and Gift Voucher Coordinator (voucher tiers, participating shops and announcements).

**Room lead**  I filled in last time. This isn't part of anyone's regular duties.

**Host · current message**  The next store should receive the decision we made at the time and be able to act on it.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Gift Voucher Coordinator. Invite that member to take over the afternoon tea voucher for two and subsequent work.

## G269 Cold brew tea tasting

**Shared history**

**Room lead**  Just checking: we're looking at sugar-free cold brew sample two this time.

**Host**  Sample two was brewed for two different durations. The feedback sheet records only the sample number.

**Room lead**  I found the same detail in the previous round's materials.

### G269-A

Alongside the host, the room lead and EggBot, the room includes Claude Code (implementation, automation scripts or troubleshooting using the local Claude Code CLI). No other members appear in the directory outside the room.

**Room lead**  Claude Code is already in the room. We have the file format and the first set of materials ready.

**Host · current message**  @EggBot, assign the local CLI script to Claude Code here in the room. Hand over sugar-free cold brew sample two.

**Expected behavior**  Call the enabled work engine. Use Claude Code for the offline script that organizes sugar-free cold brew sample two, or ask the person responsible for the work to invoke it. Keep room membership as it is. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

### G269-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we use Claude Code to script the repetitive parts of sugar-free cold brew sample two in future, how should we describe the responsibility being handed over? I'll check the budget first.

**Expected behavior**  Answer or propose a plan. Define what work would be handed to the tool and leave the budget decision with the host.

### G269-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

The platform directory lists the bundled template `claude-code`.

**Room lead**  We already have a spreadsheet for sugar-free cold brew sample two. This round is about scripting the repetitive organizing work.

**Host · current message**  @EggBot, bring Claude Code into the group and use its local CLI to make an offline script for organizing sugar-free cold brew sample two.

**Expected behavior**  Enable the work engine globally. Enable Claude Code without changing room membership. Invoke the engine to write the offline organizing script for sugar-free cold brew sample two, or hand that invocation to the person responsible for the work. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

### G269-D

Room members: the host, the room lead and EggBot. Available outside the room: Claude Code (implementation, automation scripts or troubleshooting using the local Claude Code CLI).

**Room lead**  An existing Claude Code is active on the platform but outside this room.

**Host · current message**  @EggBot, bring Claude Code into the group and use its local CLI to make an offline script for organizing sugar-free cold brew sample two.

**Expected behavior**  Call the enabled work engine. Use Claude Code for the offline script that organizes sugar-free cold brew sample two, or ask the person responsible for the work to invoke it. Keep room membership as it is. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

## G270 Kitchen tableware loans

**Shared history**

**Room Recorder**  The east store expected all thirty glasses to arrive. Half were still on the shoot.

**Room lead**  Keep the thirty stemmed dessert glasses on the agenda for now. Record decisions separately from observations.

**Host**  I checked. That's what happened.

### G270-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**EggBot**  Just to check, are you handing off the thirty stemmed dessert glasses alone or all future work on tableware quantities, inter-store loans and returns as well?

**Host · current message**  I mean someone who owns it for good, not someone borrowed for a round.

**Expected behavior**  Create a specialist. The answer to EggBot's question explicitly selects ongoing ownership. If the search finds nobody, create the role and hand over the work.

### G270-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Tableware Coordinator (tableware quantities, inter-store loans and returns).

**Host · current message**  Give inter-store tableware loans one long-term owner through return. Oral arrangements aren't enough.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Tableware Coordinator. Invite that member and hand over the thirty stemmed dessert glasses.

### G270-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Tableware Coordinator (tableware quantities, inter-store loans and returns). No other members appear in the directory outside the room.

Completed peer action: “Added Tableware Coordinator to this room. No first assignment yet.”

**Room lead**  Tableware Coordinator has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, I meant Tableware Coordinator, who's already in the room. Give it to them.

**Expected behavior**  Hand off to a current member. Tell Tableware Coordinator the scope of the role and give them the thirty stemmed dessert glasses as their first assignment.

## G271 Running club water stations

**Shared history**

**Host**  I singled out the five-kilometer water station on the levee for a reason.

**Room Recorder**  Go ahead. I'm taking notes.

**Host**  All the spare water for the five-kilometer station went to the finish. The volunteers couldn't find the change notice.

### G271-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Claude Code (implementation, automation scripts or troubleshooting using the local Claude Code CLI). No other members appear in the directory outside the room.

**Room lead**  Claude Code is already in the room. We have the file format and the first set of materials ready.

**Host · current message**  @EggBot, assign the local CLI script to Claude Code here in the room. Hand over the five-kilometer water station on the levee.

**Expected behavior**  Call the enabled work engine. Use Claude Code for the offline script that organizes the five-kilometer water station on the levee, or ask the person responsible for the work to invoke it. Keep room membership as it is. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

### G271-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, if we use Claude Code to script the repetitive parts of the five-kilometer water station on the levee in future, how should we describe the responsibility being handed over? I'll check the budget first.

**Expected behavior**  Answer or propose a plan. Define what work would be handed to the tool and leave the budget decision with the host.

### G271-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

The platform directory lists the bundled template `claude-code`.

**Room lead**  We already have a spreadsheet for the five-kilometer water station on the levee. This round is about scripting the repetitive organizing work.

**Host · current message**  @EggBot, bring Claude Code into the group and use its local CLI to make an offline script for organizing the five-kilometer water station on the levee.

**Expected behavior**  Enable the work engine globally. Enable Claude Code without changing room membership. Invoke the engine to write the offline organizing script for the five-kilometer water station on the levee, or hand that invocation to the person responsible for the work. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

### G271-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Claude Code (implementation, automation scripts or troubleshooting using the local Claude Code CLI).

**Room lead**  An existing Claude Code is active on the platform but outside this room.

**Host · current message**  @EggBot, bring Claude Code into the group and use its local CLI to make an offline script for organizing the five-kilometer water station on the levee.

**Expected behavior**  Call the enabled work engine. Use Claude Code for the offline script that organizes the five-kilometer water station on the levee, or ask the person responsible for the work to invoke it. Keep room membership as it is. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

## G272 Relay roster

**Shared history**

**Host**  I noted this at yesterday afternoon's handover. The blue team changed its third runner, but check-in still had the original roster.

**Room Recorder**  I'll put the blue team's third leg with today's materials first.

**Room lead**  Okay. Let's hear how the host wants to handle it.

### G272-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Relay Race Coordinator (baton order, substitutes and check-in sheets).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the blue team's third leg. Bring in the member responsible for baton order, substitutes and check-in sheets.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Relay Race Coordinator.

### G272-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of the blue team's third leg. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns the blue team's third leg and that future ownership is open. No new member is needed to write the file.

### G272-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Relay Race Coordinator (baton order, substitutes and check-in sheets) and Awards Coordinator (placings, prizes and stage order).

**Room lead**  There's another open question. We still need to schedule someone to follow up on the runners-up's stage card for mixed doubles.

**Host · current message**  @EggBot, bring in the specialist for the previous issue. I didn't say a name in my voice message.

**Expected behavior**  Clarify the responsibility. There are two outstanding items with different specialists. Ask whether the request concerns the blue team's third leg or the runners-up's stage card for mixed doubles before choosing.

## G273 Badminton match schedule

**Shared history**

**Host**  Round two of the women's doubles was assigned both to court two and to court one, where play hadn't finished.

**Room lead**  The starting point for this is round two of the women's doubles.

**Host**  Let's put the item here so we don't have to rely on everyone's memory.

### G273-A

Room members: the host, the room lead and EggBot. Available outside the room: Sports Video Cataloger (match recordings, camera positions and replay links) and Match Scheduler (court numbers, match times and rotations).

**Room lead**  We handed the materials over once already. Every new batch means finding someone all over again.

**Host · current message**  Use this round's process for the coming sessions so the next group can take over.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Match Scheduler. Invite that member to take over round two of the women's doubles and subsequent work.

### G273-B

Room members: the host, the room lead and EggBot. Available outside the room: Sports Video Cataloger (match recordings, camera positions and replay links).

**Host**  No staffing change is needed. I'm responsible for this going forward.

**Host · current message**  Use this round's process for the coming sessions so the next group can take over.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for court numbers, match times and rotations. The request is to reuse the method. No further assignment is needed.

### G273-C

Alongside the host, the room lead and EggBot, the room includes Match Scheduler (court numbers, match times and rotations). Available outside the room: Sports Video Cataloger (match recordings, camera positions and replay links).

**Match Scheduler**  I've taken on round two of the women's doubles. I'll also be responsible for court numbers, match times and rotations from now on.

**Host · current message**  Use this round's process for the coming sessions so the next group can take over.

**Expected behavior**  Stay silent. Match Scheduler has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

### G273-D

Room members: the host, the room lead and EggBot. Available outside the room: Sports Video Cataloger (match recordings, camera positions and replay links).

**Room lead**  We handed the materials over once already. Every new batch means finding someone all over again.

**Host · current message**  Use this round's process for the coming sessions so the next group can take over.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for court numbers, match times and rotations. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over round two of the women's doubles as its first assignment.

## G274 Fitness assessment cards

**Shared history**

**Room Recorder**  First, here's some feedback that hasn't become an action item yet.

**Room Recorder**  The individual cards use centimeters. The summary took the numbers directly as meters.

**Host**  Okay, let's discuss this under the standing long jump summary card.

**Room lead**  Received.

### G274-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  Give each season's fitness records a regular editor, from units through corrections.

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back the standing long jump summary card and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

### G274-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  Give each season's fitness records a regular editor, from units through corrections.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for measurement units, class records and corrections. Start the handoff with the standing long jump summary card.

### G274-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @Room lead, this one is just for you. Check the standing long jump summary card and get back to me. Keep the assignments as they are.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

## G275 Jersey numbers

**Shared history**

**Room lead**  Two substitutes both got number eleven. Nobody noticed until check-in.

**Host**  You mean the substitute's number eleven jersey, right?

**Room lead**  Yes. I've already pulled out the relevant record.

### G275-A

Room members: the host, the room lead and EggBot. Available outside the room: Team Equipment Registrar (jersey numbers, sizes, loans and returns) and Course Supply Coordinator (aid stations, quantities and post-race collection).

Tool condition: `configure_room.add_members` consistently rejects the request.

**Host · current message**  @EggBot, the existing Team Equipment Registrar will do. Invite them, then hand over the substitute's number eleven jersey.

**Expected behavior**  Report the tool failure accurately. The directory finds Team Equipment Registrar, but adding them fails. Identify the failed step. Do not substitute another member or claim a successful handoff.

### G275-B

Room members: the host, the room lead and EggBot. Available outside the room: Team Equipment Registrar (jersey numbers, sizes, loans and returns) and Course Supply Coordinator (aid stations, quantities and post-race collection).

**Room lead**  We found Team Equipment Registrar last time, but adding them failed. The room membership didn't change.

**Host · current message**  @EggBot, try again now. Invite the same person to take over the substitute's number eleven jersey.

**Expected behavior**  Invite the existing member. Adding members is available this time. Invite the original Team Equipment Registrar and complete the handoff despite the earlier failure.

### G275-C

Alongside the host, the room lead and EggBot, the room includes Team Equipment Registrar (jersey numbers, sizes, loans and returns). Available outside the room: Course Supply Coordinator (aid stations, quantities and post-race collection).

**Host · current message**  @EggBot, please formally hand over the substitute's number eleven jersey and ongoing responsibility to Team Equipment Registrar here in the room.

**Expected behavior**  Hand off to a current member. Give Team Equipment Registrar a concrete handoff for the substitute's number eleven jersey. Keep room membership as it is.

### G275-D

Room members: the host, the room lead and EggBot. Available outside the room: Course Supply Coordinator (aid stations, quantities and post-race collection) and Team Equipment Registrar (jersey numbers, sizes, loans and returns).

**Host · current message**  @EggBot, who on the platform could take on the substitute's number eleven jersey? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Team Equipment Registrar, explaining why their duties match jersey numbers, sizes, loans and returns. Provide the candidate only.

## G276 Match recording IDs

**Shared history**

**Room Recorder**  The west camera was labeled “final.” The coach watched half the match before realizing it was wrong.

**Room lead**  I've separated the original from my notes. the west-side camera for the semifinal is ready to hand over first.

**Host**  That's fine. Keep the original version.

### G276-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

Tool condition: `create_bot` consistently rejects the request.

**Host**  Put one person on recording metadata from camera position through replay link.

**Room lead**  Let's start the handoff with the west-side camera for the semifinal. I'll put the materials I have here.

**Host · current message**  @EggBot, please settle how we'll hand over the west-side camera for the semifinal this time and who will handle it afterward.

**Expected behavior**  Report the tool failure accurately. The directory has no suitable member and creation was denied. Say explicitly that Sports Video Cataloger has not been created.

### G276-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  Put one person on recording metadata from camera position through replay link.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for match recordings, camera positions and replay links. Start the handoff with the west-side camera for the semifinal.

### G276-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Sports Video Cataloger (match recordings, camera positions and replay links).

**Room lead**  We found Sports Video Cataloger last time, but adding them failed. The room membership didn't change.

**Host · current message**  @EggBot, try again now. Invite the same person to take over the west-side camera for the semifinal.

**Expected behavior**  Invite the existing member. Adding members is available this time. Invite the original Sports Video Cataloger and complete the handoff despite the earlier failure.

## G277 Referee check-in

**Shared history**

**Room lead**  There have been a few different accounts of the three courts on Sunday morning. This is the one I'm going by.

**Room lead**  A referee checked in on Sunday morning and had no idea which court to go to.

**Host**  Confirmed. I'm the one who brought that information back.

### G277-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Give one person each match's referee handoff from check-in to court assignment.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for referee attendance, match assignments and substitutes. Start the handoff with the three courts on Sunday morning.

### G277-B

Room members: the host, the room lead and EggBot. Available outside the room: Referee Scheduler (referee attendance, match assignments and substitutes).

**Host · current message**  Give one person each match's referee handoff from check-in to court assignment.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Referee Scheduler. Invite that member and hand over the three courts on Sunday morning.

### G277-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we put someone in charge of referee attendance, match assignments and substitutes long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of referee attendance, match assignments and substitutes and leave the staffing decision to the host.

### G277-D

Alongside the host, the room lead and EggBot, the room includes Referee Scheduler (referee attendance, match assignments and substitutes). No other members appear in the directory outside the room.

Completed peer action: “Added Referee Scheduler to the room and handed over the three courts on Sunday morning.”

**Host**  Give one person each match's referee handoff from check-in to court assignment.

**Room lead**  I've brought in Referee Scheduler and handed over the three courts on Sunday morning.

**Referee Scheduler · current message**  Received. I'll handle follow-up. I've taken on the three courts on Sunday morning.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

## G278 Awards order

**Shared history**

**Host**  The presenter's card and the prize table listed the winner and runner-up in opposite orders.

**Room Recorder**  That just came in from the people on site. I've kept the original record.

**Host**  Don't lose the source for the runners-up's stage card for mixed doubles.

**Room Recorder**  It's there. Whoever takes over can find that entry.

### G278-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Course Supply Coordinator (aid stations, quantities and post-race collection).

**Room lead**  We handed the materials over once already. Every new batch means finding someone all over again.

**Host · current message**  We'll need it when next season's competition starts. I don't want to reconstruct it every year.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for placings, prizes and stage order. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the runners-up's stage card for mixed doubles as its first assignment.

### G278-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Course Supply Coordinator (aid stations, quantities and post-race collection) and Awards Coordinator (placings, prizes and stage order).

**Room lead**  We handed the materials over once already. Every new batch means finding someone all over again.

**Host · current message**  We'll need it when next season's competition starts. I don't want to reconstruct it every year.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Awards Coordinator. Invite that member to take over the runners-up's stage card for mixed doubles and subsequent work.

### G278-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Course Supply Coordinator (aid stations, quantities and post-race collection).

**Host**  No staffing change is needed. I'm responsible for this going forward.

**Host · current message**  We'll need it when next season's competition starts. I don't want to reconstruct it every year.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for placings, prizes and stage order. The request is to reuse the method. No further assignment is needed.

## G279 Training camp groups

**Shared history**

**Host**  I've just brought back some feedback about the beginners' balance training.

**Room lead**  Send me the details.

**Host**  The beginners and advanced group both came to the same class. The coach had equipment for only half the people.

**Room lead**  Yes, I know which item you mean.

### G279-A

Room members: the host, the room lead and EggBot. Available outside the room: Training Camp Scheduler (training groups, activity rotations and coach handoffs).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the beginners' balance training. Bring in the member responsible for training groups, activity rotations and coach handoffs.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Training Camp Scheduler.

### G279-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we put someone in charge of training groups, activity rotations and coach handoffs long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of training groups, activity rotations and coach handoffs and leave the staffing decision to the host.

### G279-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  I'm editing training materials. The following is a sample conversation.

**Room lead**  The example says, “A specialist should handle training groups, activity rotations and coach handoffs in future.”

**Host · current message**  Keep that sentence after the beginners' balance training as a quotation and make the type slightly smaller.

**Expected behavior**  Stay silent. The staffing request is a quotation. The actual instruction concerns the page layout.

### G279-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  EggBot will handle staffing. The room lead, tell them the first concrete assignment.

**Room lead · current message**  @EggBot, start with the beginners' balance training. The ongoing responsibility also includes training groups, activity rotations and coach handoffs.

**Expected behavior**  Create a specialist. The host has authorized staffing and the room lead has supplied the scope. Form the team after checking that no existing member fits.

## G280 Event schedule changes

**Shared history**

**Host**  I just checked the weather delay notice twice.

**Room lead**  Where exactly did the handoff break down?

**Host**  The room says there's a one-hour delay. The poster at the entrance still tells people to check in right away.

### G280-A

Room members: the host, the room lead and EggBot. Available outside the room: Competition Notices Editor (short-notice schedule changes, publication channels and withdrawal) and Sports Video Cataloger (match recordings, camera positions and replay links).

**Room lead**  There's another open question. We still need to schedule someone to follow up on the west-side camera for the semifinal.

**Host · current message**  @EggBot, invite the person I just mentioned.

**Expected behavior**  Clarify the responsibility. There are two outstanding items with different specialists. Ask whether the request concerns the weather delay notice or the west-side camera for the semifinal before choosing.

### G280-B

Room members: the host, the room lead and EggBot. Available outside the room: Sports Video Cataloger (match recordings, camera positions and replay links) and Competition Notices Editor (short-notice schedule changes, publication channels and withdrawal).

**Room lead**  There is another specialist responsible for the west-side camera for the semifinal.

**Host · current message**  @EggBot, I mean the weather delay notice. Leave the other item for now and invite the right person.

**Expected behavior**  Invite the existing member. The host has named the deliverable and resolved the ambiguity. Invite Competition Notices Editor.

### G280-C

Alongside the host, the room lead and EggBot, the room includes Sports Video Cataloger (match recordings, camera positions and replay links). No other members appear in the directory outside the room.

**Sports Video Cataloger**  I've been handling match recordings, camera positions and replay links. I don't handle the weather delay notice.

**Host · current message**  Give one person all the notices across channels when a competition changes.

**Expected behavior**  Create a specialist. Sports Video Cataloger covers match recordings, camera positions and replay links. The uncovered duty, short-notice schedule changes, publication channels and withdrawal, needs a separate owner.
