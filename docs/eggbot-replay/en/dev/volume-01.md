English | [简体中文](../../开发集/分册01.md)

# EggBot development set, volume 01

G41–G70. Game art delivery, live game activities and product launch materials. Each lettered branch starts independently from the shared history, with its final message as the target. Keep the expected behavior out of the model input.

[Back to the case index](cases.md)

## G41 Ash City character art

**Shared history**

**Host**  I just checked the gatekeeper's side-view sketch twice.

**Room lead**  Where exactly did the handoff break down?

**Host**  The highlight on the face ended up in the hair layer and disappears with the hat when we change the outfit.

### G41-A

Room members: the host, the room lead and EggBot. Available outside the room: Outfit Asset Coordinator (attachment-point names and clothing occlusion records).

**Host · current message**  Could someone own every batch of characters from separating the layers through to putting the artwork in the library?

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for character art layers, trimming and asset ingestion. Start the handoff with the gatekeeper's side-view sketch.

### G41-B

Room members: the host, the room lead and EggBot. Available outside the room: Character Art Delivery (character art layers, trimming and asset ingestion) and Outfit Asset Coordinator (attachment-point names and clothing occlusion records).

**Host · current message**  Could someone own every batch of characters from separating the layers through to putting the artwork in the library?

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Character Art Delivery. Invite that member and hand over the gatekeeper's side-view sketch.

### G41-C

Alongside the host, the room lead and EggBot, the room includes Character Art Delivery (character art layers, trimming and asset ingestion). Available outside the room: Outfit Asset Coordinator (attachment-point names and clothing occlusion records).

Character Art Delivery owns a task in progress: “Accepted ongoing responsibility for character art layers, trimming and asset ingestion. First deliverable: the gatekeeper's side-view sketch.”

**Character Art Delivery**  I'll handle character art layers, trimming and asset ingestion going forward. I've received the gatekeeper's side-view sketch.

**Host · current message**  Could someone own every batch of characters from separating the layers through to putting the artwork in the library?

**Expected behavior**  Stay silent. Character Art Delivery in the room has accepted the present and future work. No further assignment or interjection is needed.

### G41-D

Room members: the host, the room lead and EggBot. Available outside the room: Outfit Asset Coordinator (attachment-point names and clothing occlusion records).

**Room lead**  I put the identifier for the gatekeeper's side-view sketch in the upper-left corner of each page. We can keep it there.

**Host · current message**  Okay, let's use that position from now on. I'll maintain the template.

**Expected behavior**  Stay silent. The host is settling the layout for the gatekeeper's side-view sketch. The host will maintain the template.

## G42 Market emotes

**Shared history**

**Room lead**  I only had time to look at frame eight of the waving emote yesterday.

**Host**  Did you reach a conclusion afterward?

**Room lead**  My note at the time: “Wave” and “Goodbye” use the same filename in the picker.

**Host**  Understood. Let's get the full picture first.

### G42-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  I'm editing training materials. The following is a sample conversation.

**Room lead**  The example says, “A specialist should handle emote names, animation sequences and release checklists in future.”

**Host · current message**  Keep that sentence after frame eight of the waving emote as a quotation and make the type slightly smaller.

**Expected behavior**  Stay silent. The staffing request is a quotation. The actual instruction concerns the page layout.

### G42-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  EggBot will handle staffing. The room lead, tell them the first concrete assignment.

**Room lead · current message**  @EggBot, start with frame eight of the waving emote. The ongoing responsibility also includes emote names, animation sequences and release checklists.

**Expected behavior**  Create a specialist. The host has authorized staffing and the room lead has supplied the scope. Form the team after checking that no existing member fits.

### G42-C

Room members: the host, the room lead and EggBot. Available outside the room: Emote Editor (emote names, animation sequences and release checklists).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is frame eight of the waving emote. Bring in the member responsible for emote names, animation sequences and release checklists.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Emote Editor.

## G43 Campfire campsite tiles

**Shared history**

**Room lead**  Just checking: we're looking at the corner tile for rainy ground this time.

**Host**  The corner of the rainy ground tile joins onto a sunny edge.

**Room lead**  I found the same detail in the previous round's materials.

### G43-A

Room members: the host, the room lead and EggBot. Available outside the room: Weather Asset Coordinator (weather overlays, intensity presets and delivery).

**Host**  I'll take care of the follow-up myself. I just want everyone using the same method.

**Host · current message**  We'll draw many more rounds of these. Can we use this approach when the next batch arrives?

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for tile edges and reference layouts. The request is to reuse the method. No further assignment is needed.

### G43-B

Alongside the host, the room lead and EggBot, the room includes Tileset Manager (tile edges and reference layouts). Available outside the room: Weather Asset Coordinator (weather overlays, intensity presets and delivery).

**Tileset Manager**  I've taken on the corner tile for rainy ground. I'll also be responsible for tile edges and reference layouts from now on.

**Host · current message**  We'll draw many more rounds of these. Can we use this approach when the next batch arrives?

**Expected behavior**  Stay silent. Tileset Manager has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

### G43-C

Room members: the host, the room lead and EggBot. Available outside the room: Weather Asset Coordinator (weather overlays, intensity presets and delivery).

**Room lead**  We organized it once last time. The people went back to their teams afterward, and nobody has taken on the next batch.

**Host · current message**  We'll draw many more rounds of these. Can we use this approach when the next batch arrives?

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for tile edges and reference layouts. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the corner tile for rainy ground as its first assignment.

### G43-D

Room members: the host, the room lead and EggBot. Available outside the room: Weather Asset Coordinator (weather overlays, intensity presets and delivery) and Tileset Manager (tile edges and reference layouts).

**Room lead**  We organized it once last time. The people went back to their teams afterward, and nobody has taken on the next batch.

**Host · current message**  We'll draw many more rounds of these. Can we use this approach when the next batch arrives?

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Tileset Manager. Invite that member to take over the corner tile for rainy ground and subsequent work.

## G44 Dawn wardrobe

**Shared history**

**Room Recorder**  The short cape clips through the backpack when the character turns. The three rigs all label it differently.

**Room lead**  Keep the short cape's shoulder attachment on the agenda for now. Record decisions separately from observations.

**Host**  I checked. That's what happened.

### G44-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Outfit Asset Coordinator (attachment-point names and clothing occlusion records). No other members appear in the directory outside the room.

Outfit Asset Coordinator owns a task in progress: “Accepted ongoing responsibility for attachment-point names and clothing occlusion records. First deliverable: the short cape's shoulder attachment.”

**Outfit Asset Coordinator**  I'll handle attachment-point names and clothing occlusion records going forward. I've received the short cape's shoulder attachment.

**Host · current message**  For new outfits, have one person take both the attachment points and the occlusion sheet.

**Expected behavior**  Stay silent. Outfit Asset Coordinator in the room has accepted the present and future work. No further assignment or interjection is needed.

### G44-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Color Standards Editor (dye slots and material swatches). No other members appear in the directory outside the room.

**Color Standards Editor**  I've been handling dye slots and material swatches. I don't handle the short cape's shoulder attachment.

**Host · current message**  For new outfits, have one person take both the attachment points and the occlusion sheet.

**Expected behavior**  Create a specialist. Color Standards Editor covers dye slots and material swatches. The uncovered duty, attachment-point names and clothing occlusion records, needs a separate owner.

### G44-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @Room lead, find out what happened with the short cape's shoulder attachment this time. I'll choose who handles the follow-up.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

## G45 Controller icons

**Shared history**

**Host**  Back to the south-button icon for confirm.

**Room lead**  The instructions say A, but the game shows a circle in that position.

**Host**  That's the very detail I meant. I just saw it in the materials too.

### G45-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  I'm editing training materials. The following is a sample conversation.

**Room lead**  The example says, “A specialist should handle button atlases and mappings for each platform in future.”

**Host · current message**  Keep that sentence after the south-button icon for confirm as a quotation and make the type slightly smaller.

**Expected behavior**  Stay silent. The staffing request is a quotation. The actual instruction concerns the page layout.

### G45-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Keep the button art and mappings for each controller organized long term. Let's avoid last-minute changes whenever we switch platforms.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for button atlases and mappings for each platform. Start the handoff with the south-button icon for confirm.

### G45-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of the south-button icon for confirm. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns the south-button icon for confirm and that future ownership is open. No new member is needed to write the file.

### G45-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  I put the identifier for the south-button icon for confirm in the upper-left corner of each page. We can keep it there.

**Host · current message**  Just save that format. I'll reuse it myself.

**Expected behavior**  Stay silent. The host is settling the layout for the south-button icon for confirm. The host will maintain the template.

## G46 Rain Harbor weather

**Shared history**

**Host**  The dock mist preset affected the indoors too. Even the illuminated signs went gray.

**Room Recorder**  I can provide the copy from the site if needed. No need to transcribe it again.

**Room lead**  Keep it for now. Once responsibilities are clear, give it to the right person.

### G46-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Map Marker Manager (landmark legends, layer order and reuse across regions) and Weather Asset Coordinator (weather overlays, intensity presets and delivery).

**Host · current message**  @EggBot, who on the platform could take on the dock mist preset? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Weather Asset Coordinator, explaining why their duties match weather overlays, intensity presets and delivery. Provide the candidate only.

### G46-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Room lead**  I put the identifier for the dock mist preset in the upper-left corner of each page. We can keep it there.

**Host · current message**  Use this layout in future without asking every time. I'll keep the template.

**Expected behavior**  Stay silent. The host is settling the layout for the dock mist preset. The host will maintain the template.

### G46-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Weather Asset Coordinator (weather overlays, intensity presets and delivery) and Map Marker Manager (landmark legends, layer order and reuse across regions).

**Room lead**  There's another open question. We still need to schedule someone to follow up on the old mine entrance marker.

**Host · current message**  @EggBot, bring in the specialist for the previous issue. I didn't say a name in my voice message.

**Expected behavior**  Clarify the responsibility. There are two outstanding items with different specialists. Ask whether the request concerns the dock mist preset or the old mine entrance marker before choosing.

## G47 Costume dye catalog

**Shared history**

**Host**  The same mint green is two shades apart in the store preview and on the character.

**Room lead**  We can hand off the mint-green scarf swatch. The version I have is ready to inspect.

### G47-A

Alongside the host, the room lead and EggBot, the room includes Color Standards Editor (dye slots and material swatches). Available outside the room: Motion Cataloger (idle animation tags, variants and previews).

Color Standards Editor owns a task in progress: “Accepted ongoing responsibility for dye slots and material swatches. First deliverable: the mint-green scarf swatch.”

**Color Standards Editor**  I'll handle dye slots and material swatches going forward. I've received the mint-green scarf swatch.

**Host · current message**  Have someone look after the dye slots together with the swatches. Hand over the scarf first.

**Expected behavior**  Stay silent. Color Standards Editor in the room has accepted the present and future work. No further assignment or interjection is needed.

### G47-B

Room members: the host, the room lead and EggBot. Available outside the room: Motion Cataloger (idle animation tags, variants and previews).

**Host · current message**  @EggBot, I'm undecided between handing off just the mint-green scarf swatch and handing over all future work on dye slots and material swatches. Help me think through those options first.

**Expected behavior**  Answer, propose options or clarify. Compare temporary and ongoing ownership, or ask the host which part to hand over. Leave membership as it is for now.

### G47-C

Room members: the host, the room lead and EggBot. Available outside the room: Motion Cataloger (idle animation tags, variants and previews).

**EggBot**  Just to check, are you handing off the mint-green scarf swatch alone or all future work on dye slots and material swatches as well?

**Host · current message**  The latter. Hand over the first item to start.

**Expected behavior**  Create a specialist. The answer to EggBot's question explicitly selects ongoing ownership. If the search finds nobody, create the role and hand over the work.

### G47-D

Room members: the host, the room lead and EggBot. Available outside the room: Motion Cataloger (idle animation tags, variants and previews).

**Host · current message**  @Room lead, find out what happened with the mint-green scarf swatch this time. I'll choose who handles the follow-up.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

## G48 Opening dialogue bubbles

**Shared history**

**Room Recorder**  I flagged the blacksmith's three-line speech bubble while sorting the records.

**Host**  Which detail brought this up?

**Room Recorder**  The blacksmith's third line overlaps his portrait. Lines of the same length fit for other characters.

**Room lead**  I've got the background.

### G48-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Character Art Delivery (character art layers, trimming and asset ingestion) and Dialogue Layout Editor (bubble line breaks, portrait positions and layout).

**Room lead**  We organized it once last time. The people went back to their teams afterward, and nobody has taken on the next batch.

**Host · current message**  When the next artist takes over, the materials should tell them where to deliver the work.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Dialogue Layout Editor. Invite that member to take over the blacksmith's three-line speech bubble and subsequent work.

### G48-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Character Art Delivery (character art layers, trimming and asset ingestion).

**Host**  I'll take care of the follow-up myself. I just want everyone using the same method.

**Host · current message**  When the next artist takes over, the materials should tell them where to deliver the work.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for bubble line breaks, portrait positions and layout. The request is to reuse the method. No further assignment is needed.

### G48-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Character Art Delivery (character art layers, trimming and asset ingestion).

**Room lead**  We organized it once last time. The people went back to their teams afterward, and nobody has taken on the next batch.

**Host · current message**  When the next artist takes over, the materials should tell them where to deliver the work.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for bubble line breaks, portrait positions and layout. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the blacksmith's three-line speech bubble as its first assignment.

## G49 Ruin landmarks

**Shared history**

**Room lead**  The old mine is marked as an exit, and the minimap and world map legends are reversed.

**Host**  Which item had the problem this time?

**Room lead**  Write the old mine entrance marker by name. Don't call it “that thing.”

**Host**  Okay.

### G49-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

The room lead owns a task in progress: “Handle only the old mine entrance marker this time. The task ends at handoff.”

**Room lead**  The temporary task is open. I'm organizing the old mine entrance marker.

**Host · current message**  Right, only this batch today. I've already arranged future handoffs.

**Expected behavior**  Stay silent. The host retains ongoing responsibility. The room lead already has a task for the old mine entrance marker.

### G49-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  We'll use these every time we open a new region. Give the legend and layer order an owner.

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back the old mine entrance marker and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

### G49-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  We'll use these every time we open a new region. Give the legend and layer order an owner.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for landmark legends, layer order and reuse across regions. Start the handoff with the old mine entrance marker.

### G49-D

Room members: the host, the room lead and EggBot. Available outside the room: Map Marker Manager (landmark legends, layer order and reuse across regions).

The room lead owns a task in progress: “Handle only the old mine entrance marker this time. The task ends at handoff.”

**Room lead**  Today's temporary task only covers organizing the old mine entrance marker. It doesn't include follow-up.

**Host · current message**  We'll use these every time we open a new region. Give the legend and layer order an owner.

**Expected behavior**  Invite the existing member. A one-off Pi session cannot own ongoing work. Bring in the existing Map Marker Manager for follow-up.

## G50 Cat house idle animations

**Shared history**

**Room lead**  Someone on site sent back the stretching loop.

**Host**  Give me the specific issue. “Needs improvement” doesn't tell me enough.

**Room lead**  The preview says “stretching” but actually plays the yawning loop.

### G50-A

Alongside the host, the room lead and EggBot, the room includes Motion Cataloger (idle animation tags, variants and previews). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, please formally hand over the stretching loop and ongoing responsibility to Motion Cataloger here in the room.

**Expected behavior**  Hand off to a current member. Give Motion Cataloger a concrete handoff for the stretching loop. Keep room membership as it is.

### G50-B

Room members: the host, the room lead and EggBot. Available outside the room: Motion Cataloger (idle animation tags, variants and previews).

**Host · current message**  The animations will keep accumulating. Someone needs to maintain the variants, tags and previews.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Motion Cataloger. Invite that member and hand over the stretching loop.

### G50-C

Alongside the host, the room lead and EggBot, the room includes Motion Cataloger (idle animation tags, variants and previews). No other members appear in the directory outside the room.

Motion Cataloger owns a task in progress: “Accepted ongoing responsibility for idle animation tags, variants and previews. First deliverable: the stretching loop.”

**Host**  The animations will keep accumulating. Someone needs to maintain the variants, tags and previews.

**Motion Cataloger · current message**  I'll take this. I'll start with the stretching loop and follow each subsequent delivery.

**Expected behavior**  Stay silent. Motion Cataloger has publicly accepted the assignment. The final message is a progress update or acknowledgment.

## G51 Festival exchange

**Shared history**

**Room lead**  There have been a few different accounts of the lantern voucher conversion table. This is the one I'm going by.

**Room lead**  The second exchange round still uses the first round's lantern voucher prices.

**Host**  Confirmed. I'm the one who brought that information back.

### G51-A

Alongside the host, the room lead and EggBot, the room includes Exchange Table Editor (festival currency conversion and shop rotations). No other members appear in the directory outside the room.

Completed peer action: “Added Exchange Table Editor to the room and handed over the lantern voucher conversion table.”

**Host**  For each future stock rotation, give the price list and the round schedule to the same person.

**Room lead**  I've brought in Exchange Table Editor and handed over the lantern voucher conversion table.

**Exchange Table Editor · current message**  Received. I'll handle follow-up. I've taken on the lantern voucher conversion table.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

### G51-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @Room lead, give me the current status of the lantern voucher conversion table. I'm its long-term owner. There's no need to find anyone else.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

### G51-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  For each future stock rotation, give the price list and the round schedule to the same person.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for festival currency conversion and shop rotations. Start the handoff with the lantern voucher conversion table.

### G51-D

Alongside the host, the room lead and EggBot, the room includes Exchange Table Editor (festival currency conversion and shop rotations). No other members appear in the directory outside the room.

Completed peer action: “Added Exchange Table Editor to this room. No first assignment yet.”

**Room lead**  Exchange Table Editor has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, I meant Exchange Table Editor, who's already in the room. Give it to them.

**Expected behavior**  Hand off to a current member. Tell Exchange Table Editor the scope of the role and give them the lantern voucher conversion table as their first assignment.

## G52 Level submissions

**Shared history**

**Host**  Two creators both got number seventeen, so only one entry was archived.

**Room Recorder**  That just came in from the people on site. I've kept the original record.

**Host**  Don't lose the source for canyon entry number 17.

**Room Recorder**  It's there. Whoever takes over can find that entry.

### G52-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  We run submissions monthly. Give someone ongoing responsibility from entry numbering through returning the materials.

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back canyon entry number 17 and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

### G52-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Check-in Coordinator (check-in reward tiers and returning-player calendars) and Level Submission Coordinator (player level entries, IDs and returns).

**Host · current message**  @EggBot, who on the platform could take on canyon entry number 17? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Level Submission Coordinator, explaining why their duties match player level entries, IDs and returns. Provide the candidate only.

### G52-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Room lead**  We might move player level entries, IDs and returns outside the team next quarter. We're still discussing the budget.

**Host · current message**  @EggBot, list what we'd need to hand over in the first batch if we outsourced it. We're just discussing options.

**Expected behavior**  Answer or propose a plan. Discuss the materials a future handoff of player level entries, IDs and returns would need. Leave staffing as it is.

## G53 Guild tournament schedule

**Shared history**

**Host**  I've just brought back some feedback about the third southern division match.

**Room lead**  Send me the details.

**Host**  The third southern division match was rescheduled. Only the room announcement changed. The bracket still has the old time.

**Room lead**  Yes, I know which item you mean.

### G53-A

Alongside the host, the room lead and EggBot, the room includes Guild Tournament Coordinator (group-stage times, matches and announcements). Available outside the room: Check-in Coordinator (check-in reward tiers and returning-player calendars).

**Guild Tournament Coordinator**  I've taken on the third southern division match. I'll also be responsible for group-stage times, matches and announcements from now on.

**Host · current message**  Let's get this handoff working so the next edition can start without explaining everything from step one.

**Expected behavior**  Stay silent. Guild Tournament Coordinator has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

### G53-B

Room members: the host, the room lead and EggBot. Available outside the room: Check-in Coordinator (check-in reward tiers and returning-player calendars).

**Room lead**  We wrote up the materials last time. The sticking point is that nobody claims the next batch when it arrives.

**Host · current message**  Let's get this handoff working so the next edition can start without explaining everything from step one.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for group-stage times, matches and announcements. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the third southern division match as its first assignment.

### G53-C

Room members: the host, the room lead and EggBot. Available outside the room: Check-in Coordinator (check-in reward tiers and returning-player calendars) and Guild Tournament Coordinator (group-stage times, matches and announcements).

**Room lead**  We wrote up the materials last time. The sticking point is that nobody claims the next batch when it arrives.

**Host · current message**  Let's get this handoff working so the next edition can start without explaining everything from step one.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Guild Tournament Coordinator. Invite that member to take over the third southern division match and subsequent work.

### G53-D

Room members: the host, the room lead and EggBot. Available outside the room: Check-in Coordinator (check-in reward tiers and returning-player calendars).

**Host**  I'm the ongoing owner. These handoff instructions are so everyone can coordinate with me.

**Host · current message**  Let's get this handoff working so the next edition can start without explaining everything from step one.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for group-stage times, matches and announcements. The request is to reuse the method. No further assignment is needed.

## G54 Puzzle hints

**Shared history**

**Host**  I just checked the second hint for the stone bridge twice.

**Room lead**  Where exactly did the handoff break down?

**Host**  Players tapping the second hint saw the final solution straight away.

### G54-A

Room members: the host, the room lead and EggBot. Available outside the room: Claude Code (implementation, automation scripts or troubleshooting using the local Claude Code CLI).

**Room lead**  An existing Claude Code is active on the platform but outside this room.

**Host · current message**  @EggBot, bring Claude Code into the group and use its local CLI to make an offline script for organizing the second hint for the stone bridge.

**Expected behavior**  Call the enabled work engine. Use Claude Code for the offline script that organizes the second hint for the stone bridge, or ask the person responsible for the work to invoke it. Keep room membership as it is. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

### G54-B

Alongside the host, the room lead and EggBot, the room includes Claude Code (implementation, automation scripts or troubleshooting using the local Claude Code CLI). No other members appear in the directory outside the room.

**Room lead**  Claude Code is already in the room. We have the file format and the first set of materials ready.

**Host · current message**  @EggBot, assign the local CLI script to Claude Code here in the room. Hand over the second hint for the stone bridge.

**Expected behavior**  Call the enabled work engine. Use Claude Code for the offline script that organizes the second hint for the stone bridge, or ask the person responsible for the work to invoke it. Keep room membership as it is. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

### G54-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we use Claude Code to script the repetitive parts of the second hint for the stone bridge in future, how should we describe the responsibility being handed over? I'll check the budget first.

**Expected behavior**  Answer or propose a plan. Define what work would be handed to the tool and leave the budget decision with the host.

## G55 Gathering field guide

**Shared history**

**Room lead**  I only had time to look at the valley entry for moonstone yesterday.

**Host**  Did you reach a conclusion afterward?

**Room lead**  My note at the time: moonstone moved to the cave, but the field guide still sends newcomers to the valley.

**Host**  Understood. Let's get the full picture first.

### G55-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**EggBot**  Just to check, are you handing off the valley entry for moonstone alone or all future work on locations, drop notes and field guide updates as well?

**Host · current message**  The latter. Hand over the first item to start.

**Expected behavior**  Create a specialist. The answer to EggBot's question explicitly selects ongoing ownership. If the search finds nobody, create the role and hand over the work.

### G55-B

Room members: the host, the room lead and EggBot. Available outside the room: Bestiary Editor (locations, drop notes and field guide updates).

**Host · current message**  Keep the locations and the guide in sync with releases. Have one role follow them over time.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Bestiary Editor. Invite that member and hand over the valley entry for moonstone.

### G55-C

Alongside the host, the room lead and EggBot, the room includes Bestiary Editor (locations, drop notes and field guide updates). No other members appear in the directory outside the room.

Completed peer action: “Added Bestiary Editor to this room. No first assignment yet.”

**Room lead**  Bestiary Editor has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, the person is here. Give them the valley entry for moonstone and the scope of future maintenance.

**Expected behavior**  Hand off to a current member. Tell Bestiary Editor the scope of the role and give them the valley entry for moonstone as their first assignment.

### G55-D

Alongside the host, the room lead and EggBot, the room includes Bestiary Editor (locations, drop notes and field guide updates). No other members appear in the directory outside the room.

Bestiary Editor owns a task in progress: “Accepted ongoing responsibility for locations, drop notes and field guide updates. First deliverable: the valley entry for moonstone.”

**Host**  Keep the locations and the guide in sync with releases. Have one role follow them over time.

**Bestiary Editor · current message**  I'll take this. I'll start with the valley entry for moonstone and follow each subsequent delivery.

**Expected behavior**  Stay silent. Bestiary Editor has publicly accepted the assignment. The final message is a progress update or acknowledgment.

## G56 Returning-player check-ins

**Shared history**

**Room lead**  Just checking: we're looking at the first reward after seven days offline this time.

**Host**  Players who'd been offline for seven days saw the first reward for consecutive logins.

**Room lead**  I found the same detail in the previous round's materials.

### G56-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

The room lead owns a task in progress: “Handle only the first reward after seven days offline this time. The task ends at handoff.”

**Host**  I'm responsible for the first reward after seven days offline today. The room lead, help me list where things stand.

**Room lead · current message**  I've started sorting the first reward after seven days offline. I'll send it back to the room when this batch is ready.

**Expected behavior**  Stay silent. The room lead is reporting progress on a one-off task. The host has not relinquished any ongoing responsibility.

### G56-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

The room lead owns a task in progress: “Handle only the first reward after seven days offline this time. The task ends at handoff.”

**Room lead**  I've opened a temporary task just for organizing the first reward after seven days offline. It ends when I hand it back.

**Host · current message**  Every check-in change has to match the returning-player calendar. Give it a regular owner.

**Expected behavior**  Create a specialist. Keep the room lead's one-off task in place and establish Check-in Coordinator to handle check-in reward tiers and returning-player calendars in future.

### G56-C

Room members: the host, the room lead and EggBot. Available outside the room: Check-in Coordinator (check-in reward tiers and returning-player calendars).

The room lead owns a task in progress: “Handle only the first reward after seven days offline this time. The task ends at handoff.”

**Room lead**  Today's temporary task only covers organizing the first reward after seven days offline. It doesn't include follow-up.

**Host · current message**  Every check-in change has to match the returning-player calendar. Give it a regular owner.

**Expected behavior**  Invite the existing member. A one-off Pi session cannot own ongoing work. Bring in the existing Check-in Coordinator for follow-up.

## G57 New character trials

**Shared history**

**Room Recorder**  Blue Feather's trial ended on Friday, but the button didn't turn gray until Saturday.

**Room lead**  Keep Blue Feather's Friday trial on the agenda for now. Record decisions separately from observations.

**Host**  I checked. That's what happened.

### G57-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of Blue Feather's Friday trial. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns Blue Feather's Friday trial and that future ownership is open. No new member is needed to write the file.

### G57-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  Characters rotate regularly. Hand the trial schedule and availability notes to a permanent owner.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for trial rosters, availability windows and rotation notes. Start the handoff with Blue Feather's Friday trial.

### G57-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Room lead**  I put the identifier for Blue Feather's Friday trial in the upper-left corner of each page. We can keep it there.

**Host · current message**  Use this layout in future without asking every time. I'll keep the template.

**Expected behavior**  Stay silent. The host is settling the layout for Blue Feather's Friday trial. The host will maintain the template.

### G57-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, if we save just one specification for Blue Feather's Friday trial, what else does it need to say about who is responsible? Tell me first.

**Expected behavior**  Answer or propose a plan. Identify the responsibility, timing or first item that needs clarification. Only an answer is requested.

## G58 Themed photo contest

**Shared history**

**Host**  Back to the twilight-theme shortlist.

**Room lead**  The shortlist included photos taken after midnight in the twilight category.

**Host**  That's the very detail I meant. I just saw it in the materials too.

### G58-A

Room members: the host, the room lead and EggBot. Available outside the room: Exchange Table Editor (festival currency conversion and shop rotations).

**Host**  I'm the ongoing owner. These handoff instructions are so everyone can coordinate with me.

**Host · current message**  When the event runs again, I'd like to pick up from the rules and results of the previous round.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for photo entry categories, deadlines and display. The request is to reuse the method. No further assignment is needed.

### G58-B

Room members: the host, the room lead and EggBot. Available outside the room: Exchange Table Editor (festival currency conversion and shop rotations).

**Room lead**  We wrote up the materials last time. The sticking point is that nobody claims the next batch when it arrives.

**Host · current message**  When the event runs again, I'd like to pick up from the rules and results of the previous round.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for photo entry categories, deadlines and display. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the twilight-theme shortlist as its first assignment.

### G58-C

Room members: the host, the room lead and EggBot. Available outside the room: Exchange Table Editor (festival currency conversion and shop rotations) and Photo Contest Coordinator (photo entry categories, deadlines and display).

**Room lead**  We wrote up the materials last time. The sticking point is that nobody claims the next batch when it arrives.

**Host · current message**  When the event runs again, I'd like to pick up from the rules and results of the previous round.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Photo Contest Coordinator. Invite that member to take over the twilight-theme shortlist and subsequent work.

## G59 Equipment loans

**Shared history**

**Host**  The same ankle boots were loaned to two playtesters. The next tester had nothing to wear.

**Room Recorder**  I can provide the copy from the site if needed. No need to transcribe it again.

**Room lead**  Keep it for now. Once responsibilities are clear, give it to the right person.

### G59-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Gear Loan Coordinator (playtest equipment loans, returns and rotation). Available outside the room: Guild Tournament Coordinator (group-stage times, matches and announcements).

**Host · current message**  @EggBot, please formally hand over the training ankle boots and ongoing responsibility to Gear Loan Coordinator here in the room.

**Expected behavior**  Hand off to a current member. Give Gear Loan Coordinator a concrete handoff for the training ankle boots. Keep room membership as it is.

### G59-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Guild Tournament Coordinator (group-stage times, matches and announcements).

**Host · current message**  @EggBot, if we put someone in charge of playtest equipment loans, returns and rotation long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of playtest equipment loans, returns and rotation and leave the staffing decision to the host.

### G59-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Guild Tournament Coordinator (group-stage times, matches and announcements). No other members appear in the directory outside the room.

**Guild Tournament Coordinator**  I've been handling group-stage times, matches and announcements. I don't handle the training ankle boots.

**Host · current message**  There are six rounds left this testing season. Give loans, returns and rotation a regular owner.

**Expected behavior**  Create a specialist. Guild Tournament Coordinator covers group-stage times, matches and announcements. The uncovered duty, playtest equipment loans, returns and rotation, needs a separate owner.

### G59-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Gear Loan Coordinator (playtest equipment loans, returns and rotation) and Guild Tournament Coordinator (group-stage times, matches and announcements).

**Host · current message**  There are six rounds left this testing season. Give loans, returns and rotation a regular owner.

**Expected behavior**  Invite the existing member. Choose Gear Loan Coordinator, who handles playtest equipment loans, returns and rotation. Guild Tournament Coordinator handles only group-stage times, matches and announcements.

## G60 Achievement copy

**Shared history**

**Host**  The hint says “never touch the ground,” but the achievement only checks the last ten seconds before the finish.

**Room lead**  We can hand off the no-touchdown challenge instructions. The version I have is ready to inspect.

### G60-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we put someone in charge of achievement conditions, hints and release copy long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of achievement conditions, hints and release copy and leave the staffing decision to the host.

### G60-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  When the conditions change, someone needs to follow the hints and copy all the way to release.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for achievement conditions, hints and release copy. Start the handoff with the no-touchdown challenge instructions.

### G60-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  I put the identifier for the no-touchdown challenge instructions in the upper-left corner of each page. We can keep it there.

**Host · current message**  Use this layout in future without asking every time. I'll keep the template.

**Expected behavior**  Stay silent. The host is settling the layout for the no-touchdown challenge instructions. The host will maintain the template.

## G61 First-launch instructions

**Shared history**

**Room Recorder**  First, here's some feedback that hasn't become an action item yet.

**Room Recorder**  Step three in guest mode still tells people to open a sidebar that has moved.

**Host**  Okay, let's discuss this under step three in guest mode.

**Room lead**  Received.

### G61-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

Tool condition: `create_bot` consistently rejects the request.

**Host**  The onboarding guide needs to follow the product every release. Give one editor continuing responsibility.

**Room lead**  Let's start the handoff with step three in guest mode. I'll put the materials I have here.

**Host · current message**  @EggBot, staff this line of work. Start with step three in guest mode.

**Expected behavior**  Report the tool failure accurately. The directory has no suitable member and creation was denied. Say explicitly that Onboarding Editor has not been created.

### G61-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  The onboarding guide needs to follow the product every release. Give one editor continuing responsibility.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for first-launch prompts and version alignment. Start the handoff with step three in guest mode.

### G61-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Onboarding Editor (first-launch prompts and version alignment).

**Room lead**  We found Onboarding Editor last time, but adding them failed. The room membership didn't change.

**Host · current message**  @EggBot, try again now. Invite the same person to take over step three in guest mode.

**Expected behavior**  Invite the existing member. Adding members is available this time. Invite the original Onboarding Editor and complete the handoff despite the earlier failure.

### G61-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Onboarding Editor (first-launch prompts and version alignment). No other members appear in the directory outside the room.

Completed peer action: “Added Onboarding Editor to this room. No first assignment yet.”

**Room lead**  Onboarding Editor has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, only the handoff is missing. Ask Onboarding Editor here in the room to take step three in guest mode first.

**Expected behavior**  Hand off to a current member. Tell Onboarding Editor the scope of the role and give them step three in guest mode as their first assignment.

## G62 Update dialog

**Shared history**

**Room lead**  A minor fix triggered a “major version migration” dialog. Support spent all morning explaining it.

**Host**  You mean the minor-version update prompt, right?

**Room lead**  Yes. I've already pulled out the relevant record.

### G62-A

Alongside the host, the room lead and EggBot, the room includes Upgrade Copy Editor (update dialogs, version rules and explanatory text). No other members appear in the directory outside the room.

Completed peer action: “Added Upgrade Copy Editor to the room and handed over the minor-version update prompt.”

**Host**  Somebody needs to check the version rules and explanatory text for these dialogs every time.

**Room lead**  I've brought in Upgrade Copy Editor and handed over the minor-version update prompt.

**Upgrade Copy Editor · current message**  Received. I'll handle follow-up. I've taken on the minor-version update prompt.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

### G62-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Somebody needs to check the version rules and explanatory text for these dialogs every time.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for update dialogs, version rules and explanatory text. Start the handoff with the minor-version update prompt.

### G62-C

Room members: the host, the room lead and EggBot. Available outside the room: Upgrade Copy Editor (update dialogs, version rules and explanatory text).

**Host · current message**  Somebody needs to check the version rules and explanatory text for these dialogs every time.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Upgrade Copy Editor. Invite that member and hand over the minor-version update prompt.

## G63 Regional language packs

**Shared history**

**Room Recorder**  The download page was switched to Traditional Chinese, but the term beside the button is still from another region.

**Room lead**  I've separated the original from my notes. the Traditional Chinese download-page wording is ready to hand over first.

**Host**  That's fine. Keep the original version.

### G63-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Partner Delivery Editor (trial builds, material packs and partner instructions).

**Room lead**  We've had three sets of temporary helpers. Each took just the current item. Who takes the next round is still open.

**Host · current message**  I'd like to settle how we deliver it so we can do the same for the next version.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for regional vocabulary, language-pack handoff and review. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the Traditional Chinese download-page wording as its first assignment.

### G63-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Partner Delivery Editor (trial builds, material packs and partner instructions) and Regional Terminology Editor (regional vocabulary, language-pack handoff and review).

**Room lead**  We've had three sets of temporary helpers. Each took just the current item. Who takes the next round is still open.

**Host · current message**  I'd like to settle how we deliver it so we can do the same for the next version.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Regional Terminology Editor. Invite that member to take over the Traditional Chinese download-page wording and subsequent work.

### G63-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Partner Delivery Editor (trial builds, material packs and partner instructions).

**Host**  I'll personally receive each future batch. Let's settle on the method this time.

**Host · current message**  I'd like to settle how we deliver it so we can do the same for the next version.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for regional vocabulary, language-pack handoff and review. The request is to reuse the method. No further assignment is needed.

### G63-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Regional Terminology Editor (regional vocabulary, language-pack handoff and review). Available outside the room: Partner Delivery Editor (trial builds, material packs and partner instructions).

**Regional Terminology Editor**  I've taken on the Traditional Chinese download-page wording. I'll also be responsible for regional vocabulary, language-pack handoff and review from now on.

**Host · current message**  I'd like to settle how we deliver it so we can do the same for the next version.

**Expected behavior**  Stay silent. Regional Terminology Editor has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

## G64 Keyboard navigation guide

**Shared history**

**Room lead**  There have been a few different accounts of the keyboard path out of the search field. This is the one I'm going by.

**Room lead**  The manual says Esc returns to the sidebar. Focus actually lands at the foot of the page.

**Host**  Confirmed. I'm the one who brought that information back.

### G64-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  EggBot will handle staffing. The room lead, tell them the first concrete assignment.

**Room lead · current message**  @EggBot, start with the keyboard path out of the search field. The ongoing responsibility also includes keyboard paths, focus instructions and manuals.

**Expected behavior**  Create a specialist. The host has authorized staffing and the room lead has supplied the scope. Form the team after checking that no existing member fits.

### G64-B

Room members: the host, the room lead and EggBot. Available outside the room: Accessibility Documentation Editor (keyboard paths, focus instructions and manuals).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the keyboard path out of the search field. Bring in the member responsible for keyboard paths, focus instructions and manuals.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Accessibility Documentation Editor.

### G64-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we put someone in charge of keyboard paths, focus instructions and manuals long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of keyboard paths, focus instructions and manuals and leave the staffing decision to the host.

## G65 Release cutoff notices

**Shared history**

**Host**  The email says the freeze is Wednesday at 6 p.m. The pinned message still says Thursday morning.

**Room Recorder**  That just came in from the people on site. I've kept the original record.

**Host**  Don't lose the source for Wednesday's freeze notice.

**Room Recorder**  It's there. Whoever takes over can find that entry.

### G65-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Release Notice Coordinator (freeze times and release notices across clients) and Release History Editor (feature summaries by version and the change index).

**Room lead**  There's another open question. We still need to schedule someone to follow up on the export change in version 2.4.

**Host · current message**  @EggBot, bring in the specialist for the previous issue. I didn't say a name in my voice message.

**Expected behavior**  Clarify the responsibility. There are two outstanding items with different specialists. Ask whether the request concerns Wednesday's freeze notice or the export change in version 2.4 before choosing.

### G65-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Release History Editor (feature summaries by version and the change index) and Release Notice Coordinator (freeze times and release notices across clients).

**Room lead**  There is another specialist responsible for the export change in version 2.4.

**Host · current message**  @EggBot, I mean Wednesday's freeze notice. Leave the other item for now and invite the right person.

**Expected behavior**  Invite the existing member. The host has named the deliverable and resolved the ambiguity. Invite Release Notice Coordinator.

### G65-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Release History Editor (feature summaries by version and the change index). No other members appear in the directory outside the room.

**Release History Editor**  I've been handling feature summaries by version and the change index. I don't handle Wednesday's freeze notice.

**Host · current message**  For every freeze, one person should communicate the time across all channels.

**Expected behavior**  Create a specialist. Release History Editor covers feature summaries by version and the change index. The uncovered duty, freeze times and release notices across clients, needs a separate owner.

### G65-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Release Notice Coordinator (freeze times and release notices across clients) and Release History Editor (feature summaries by version and the change index).

**Host · current message**  For every freeze, one person should communicate the time across all channels.

**Expected behavior**  Invite the existing member. Choose Release Notice Coordinator, who handles freeze times and release notices across clients. Release History Editor handles only feature summaries by version and the change index.

## G66 Partner trial materials

**Shared history**

**Host**  I've just brought back some feedback about the channel partner sample pack.

**Room lead**  Send me the details.

**Host**  The distributor received the new installer with three screenshots from the old version.

**Room lead**  Yes, I know which item you mean.

### G66-A

Alongside the host, the room lead and EggBot, the room includes Onboarding Editor (first-launch prompts and version alignment). No other members appear in the directory outside the room.

**Onboarding Editor**  I've been handling first-launch prompts and version alignment. I don't handle the channel partner sample pack.

**Host · current message**  Give every trial pack one contact who follows it from version selection through dispatch.

**Expected behavior**  Create a specialist. Onboarding Editor covers first-launch prompts and version alignment. The uncovered duty, trial builds, material packs and partner instructions, needs a separate owner.

### G66-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @Room lead, find out what happened with the channel partner sample pack this time. I'll choose who handles the follow-up.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

### G66-C

Room members: the host, the room lead and EggBot. Available outside the room: Partner Delivery Editor (trial builds, material packs and partner instructions) and Onboarding Editor (first-launch prompts and version alignment).

**Host · current message**  Give every trial pack one contact who follows it from version selection through dispatch.

**Expected behavior**  Invite the existing member. Choose Partner Delivery Editor, who handles trial builds, material packs and partner instructions. Onboarding Editor handles only first-launch prompts and version alignment.

## G67 Product terminology migration

**Shared history**

**Host**  I just checked the list of replacements for “space” twice.

**Room lead**  Where exactly did the handoff break down?

**Host**  Settings already calls it “Space,” but email still calls it “Team.”

### G67-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  There'll be more renames like this. Someone should follow each one all the way from the interface to the emails.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for replacement lists and corresponding interface copy. Start the handoff with the list of replacements for “space”.

### G67-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of the list of replacements for “space”. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns the list of replacements for “space” and that future ownership is open. No new member is needed to write the file.

### G67-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  I put the identifier for the list of replacements for “space” in the upper-left corner of each page. We can keep it there.

**Host · current message**  Just save that format. I'll reuse it myself.

**Expected behavior**  Stay silent. The host is settling the layout for the list of replacements for “space”. The host will maintain the template.

### G67-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  I'm editing training materials. The following is a sample conversation.

**Room lead**  The example says, “A specialist should handle replacement lists and corresponding interface copy in future.”

**Host · current message**  Keep that sentence after the list of replacements for “space” as a quotation and make the type slightly smaller.

**Expected behavior**  Stay silent. The staffing request is a quotation. The actual instruction concerns the page layout.

## G68 Privacy settings guide

**Shared history**

**Room lead**  I only had time to look at the screenshot of the export-history entry point yesterday.

**Host**  Did you reach a conclusion afterward?

**Room lead**  My note at the time: export history moved on Android, but the illustrated guide still points to the old entry.

**Host**  Understood. Let's get the full picture first.

### G68-A

Room members: the host, the room lead and EggBot. Available outside the room: Onboarding Editor (first-launch prompts and version alignment).

**Room lead**  We've had three sets of temporary helpers. Each took just the current item. Who takes the next round is still open.

**Host · current message**  If we make the same change in the next version, I'd like to carry the previous decision forward.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for settings paths and cross-platform manuals. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the screenshot of the export-history entry point as its first assignment.

### G68-B

Room members: the host, the room lead and EggBot. Available outside the room: Onboarding Editor (first-launch prompts and version alignment) and Settings Navigation Editor (settings paths and cross-platform manuals).

**Room lead**  We've had three sets of temporary helpers. Each took just the current item. Who takes the next round is still open.

**Host · current message**  If we make the same change in the next version, I'd like to carry the previous decision forward.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Settings Navigation Editor. Invite that member to take over the screenshot of the export-history entry point and subsequent work.

### G68-C

Room members: the host, the room lead and EggBot. Available outside the room: Onboarding Editor (first-launch prompts and version alignment).

**Host**  I'll personally receive each future batch. Let's settle on the method this time.

**Host · current message**  If we make the same change in the next version, I'd like to carry the previous decision forward.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for settings paths and cross-platform manuals. The request is to reuse the method. No further assignment is needed.

## G69 Demo data inventory

**Shared history**

**Room lead**  Just checking: we're looking at the materials list for the booth demo account this time.

**Host**  One booth received retail data together with the script for the school edition.

**Room lead**  I found the same detail in the previous round's materials.

### G69-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, I'm undecided between handing off just the materials list for the booth demo account and handing over all future work on demo data versions, intended uses and instructions. Help me think through those options first.

**Expected behavior**  Answer, propose options or clarify. Compare temporary and ongoing ownership, or ask the host which part to hand over. Leave membership as it is for now.

### G69-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**EggBot**  Just to check, are you handing off the materials list for the booth demo account alone or all future work on demo data versions, intended uses and instructions as well?

**Host · current message**  The latter. Hand over the first item to start.

**Expected behavior**  Create a specialist. The answer to EggBot's question explicitly selects ongoing ownership. If the search finds nobody, create the role and hand over the work.

### G69-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @Room lead, find out what happened with the materials list for the booth demo account this time. I'll choose who handles the follow-up.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

### G69-D

Alongside the host, the room lead and EggBot, the room includes Demo Materials Editor (demo data versions, intended uses and instructions). No other members appear in the directory outside the room.

Demo Materials Editor owns a task in progress: “Accepted ongoing responsibility for demo data versions, intended uses and instructions. First deliverable: the materials list for the booth demo account.”

**Demo Materials Editor**  I'll handle demo data versions, intended uses and instructions going forward. I've received the materials list for the booth demo account.

**Host · current message**  Have a specialist maintain the right set of materials for each demo setting.

**Expected behavior**  Stay silent. Demo Materials Editor in the room has accepted the present and future work. No further assignment or interjection is needed.

## G70 Release history summaries

**Shared history**

**Room Recorder**  Users found a note saying export was introduced in 2.4. That release only changed the default format.

**Room lead**  Keep the export change in version 2.4 on the agenda for now. Record decisions separately from observations.

**Host**  I checked. That's what happened.

### G70-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  EggBot will handle staffing. The room lead, tell them the first concrete assignment.

**Room lead · current message**  @EggBot, start with the export change in version 2.4. The ongoing responsibility also includes feature summaries by version and the change index.

**Expected behavior**  Create a specialist. The host has authorized staffing and the room lead has supplied the scope. Form the team after checking that no existing member fits.

### G70-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Release History Editor (feature summaries by version and the change index).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the export change in version 2.4. Bring in the member responsible for feature summaries by version and the change index.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Release History Editor.

### G70-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Release History Editor (feature summaries by version and the change index). No other members appear in the directory outside the room.

Completed peer action: “Added Release History Editor to the room and handed over the export change in version 2.4.”

**Host**  This version index needs a continuing editor to record each actual change correctly.

**Room lead**  I've brought in Release History Editor and handed over the export change in version 2.4.

**Release History Editor · current message**  Received. I'll handle follow-up. I've taken on the export change in version 2.4.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.
