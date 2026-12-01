English | [简体中文](../../开发集/分册06.md)

# EggBot development set, volume 06

G191–G220. Product design, business reporting and office technology. Each lettered branch starts independently from the shared history, with its final message as the target. Keep the expected behavior out of the model input.

[Back to the case index](cases.md)

## G191 Component names

**Shared history**

**Room lead**  Two components are both called “compact.” Development picked the mobile one by mistake.

**Host**  You mean the filter bar's compact state, right?

**Room lead**  Yes. I've already pulled out the relevant record.

### G191-A

Room members: the host, the room lead and EggBot. Available outside the room: Component Library Editor (component names, variants and design notes) and Interaction Motion Editor (motion timing, triggers and specifications).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the filter bar's compact state. Bring in the member responsible for component names, variants and design notes.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Component Library Editor.

### G191-B

Room members: the host, the room lead and EggBot. Available outside the room: Interaction Motion Editor (motion timing, triggers and specifications).

**Host · current message**  @EggBot, if we put someone in charge of component names, variants and design notes long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of component names, variants and design notes and leave the staffing decision to the host.

### G191-C

Room members: the host, the room lead and EggBot. Available outside the room: Interaction Motion Editor (motion timing, triggers and specifications).

**Host**  I'm editing training materials. The following is a sample conversation.

**Room lead**  The example says, “A specialist should handle component names, variants and design notes in future.”

**Host · current message**  Keep that sentence after the filter bar's compact state as a quotation and make the type slightly smaller.

**Expected behavior**  Stay silent. The staffing request is a quotation. The actual instruction concerns the page layout.

### G191-D

Room members: the host, the room lead and EggBot. Available outside the room: Interaction Motion Editor (motion timing, triggers and specifications).

**Host**  EggBot will handle staffing. The room lead, tell them the first concrete assignment.

**Room lead · current message**  @EggBot, start with the filter bar's compact state. The ongoing responsibility also includes component names, variants and design notes.

**Expected behavior**  Create a specialist. The host has authorized staffing and the room lead has supplied the scope. Form the team after checking that no existing member fits.

## G192 Type hierarchy

**Shared history**

**Room Recorder**  The annotation says body text 12, but the sample refers to subheading 14.

**Room lead**  I've separated the original from my notes. the dashboard subheading is ready to hand over first.

**Host**  That's fine. Keep the original version.

### G192-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Typography Standards Editor (type hierarchy, visual examples and page references) and Form Copy Editor (error messages, matching fields and product tone).

**Room lead**  There's another open question. We still need to schedule someone to follow up on the extra digit in the postal code field.

**Host · current message**  @EggBot, invite the person I just mentioned.

**Expected behavior**  Clarify the responsibility. There are two outstanding items with different specialists. Ask whether the request concerns the dashboard subheading or the extra digit in the postal code field before choosing.

### G192-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Form Copy Editor (error messages, matching fields and product tone) and Typography Standards Editor (type hierarchy, visual examples and page references).

**Room lead**  There is another specialist responsible for the extra digit in the postal code field.

**Host · current message**  @EggBot, I mean the dashboard subheading. Leave the other item for now and invite the right person.

**Expected behavior**  Invite the existing member. The host has named the deliverable and resolved the ambiguity. Invite Typography Standards Editor.

### G192-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Form Copy Editor (error messages, matching fields and product tone). No other members appear in the directory outside the room.

**Form Copy Editor**  I've been handling error messages, matching fields and product tone. I don't handle the dashboard subheading.

**Host · current message**  Have someone keep the type hierarchy and reference examples aligned across platforms.

**Expected behavior**  Create a specialist. Form Copy Editor covers error messages, matching fields and product tone. The uncovered duty, type hierarchy, visual examples and page references, needs a separate owner.

## G193 Theme color releases

**Shared history**

**Room lead**  There have been a few different accounts of the secondary button in dark mode. This is the one I'm going by.

**Room lead**  The secondary button in dark mode still uses the disabled color for a light background.

**Host**  Confirmed. I'm the one who brought that information back.

### G193-A

Room members: the host, the room lead and EggBot. Available outside the room: Icon Standards Editor (icon meanings, contexts of use and replacements) and Color Asset Manager (theme color values, state mappings and change notes).

**Room lead**  We have the forms and procedures. Nobody took responsibility for the next handoff either of the last two times.

**Host · current message**  We'll hit this again on the next interface revision. Let's settle how to handle it.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Color Asset Manager. Invite that member to take over the secondary button in dark mode and subsequent work.

### G193-B

Room members: the host, the room lead and EggBot. Available outside the room: Icon Standards Editor (icon meanings, contexts of use and replacements).

**Host**  No staffing change is needed. I'm responsible for this going forward.

**Host · current message**  We'll hit this again on the next interface revision. Let's settle how to handle it.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for theme color values, state mappings and change notes. The request is to reuse the method. No further assignment is needed.

### G193-C

Alongside the host, the room lead and EggBot, the room includes Color Asset Manager (theme color values, state mappings and change notes). Available outside the room: Icon Standards Editor (icon meanings, contexts of use and replacements).

**Color Asset Manager**  I've taken on the secondary button in dark mode. I'll also be responsible for theme color values, state mappings and change notes from now on.

**Host · current message**  We'll hit this again on the next interface revision. Let's settle how to handle it.

**Expected behavior**  Stay silent. Color Asset Manager has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

### G193-D

Room members: the host, the room lead and EggBot. Available outside the room: Icon Standards Editor (icon meanings, contexts of use and replacements).

**Room lead**  We have the forms and procedures. Nobody took responsibility for the next handoff either of the last two times.

**Host · current message**  We'll hit this again on the next interface revision. Let's settle how to handle it.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for theme color values, state mappings and change notes. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the secondary button in dark mode as its first assignment.

## G194 Animation duration table

**Shared history**

**Host**  The design prototype closes with ease-out, but the spec still says linear.

**Room Recorder**  That just came in from the people on site. I've kept the original record.

**Host**  Don't lose the source for the drawer's closing easing curve.

**Room Recorder**  It's there. Whoever takes over can find that entry.

### G194-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  Have someone keep the prototype and specification aligned every time a motion changes.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for motion timing, triggers and specifications. Start the handoff with the drawer's closing easing curve.

### G194-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of the drawer's closing easing curve. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns the drawer's closing easing curve and that future ownership is open. No new member is needed to write the file.

### G194-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Room lead**  I put the identifier for the drawer's closing easing curve in the upper-left corner of each page. We can keep it there.

**Host · current message**  Okay, let's use that position from now on. I'll maintain the template.

**Expected behavior**  Stay silent. The host is settling the layout for the drawer's closing easing curve. The host will maintain the template.

## G195 Form error messages

**Shared history**

**Host**  I've just brought back some feedback about the extra digit in the postal code field.

**Room lead**  Send me the details.

**Host**  An invalid postal code triggers “Invalid email address.”

**Room lead**  Yes, I know which item you mean.

### G195-A

Room members: the host, the room lead and EggBot. Available outside the room: Form Copy Editor (error messages, matching fields and product tone) and Review Feedback Editor (consolidating review comments, decisions and responses).

**Room lead**  There's another open question. We still need to schedule someone to follow up on the back-navigation path on the settings page.

**Host · current message**  @EggBot, invite the person I just mentioned.

**Expected behavior**  Clarify the responsibility. There are two outstanding items with different specialists. Ask whether the request concerns the extra digit in the postal code field or the back-navigation path on the settings page before choosing.

### G195-B

Room members: the host, the room lead and EggBot. Available outside the room: Review Feedback Editor (consolidating review comments, decisions and responses) and Form Copy Editor (error messages, matching fields and product tone).

**Room lead**  There is another specialist responsible for the back-navigation path on the settings page.

**Host · current message**  @EggBot, I mean the extra digit in the postal code field. Leave the other item for now and invite the right person.

**Expected behavior**  Invite the existing member. The host has named the deliverable and resolved the ambiguity. Invite Form Copy Editor.

### G195-C

Room members: the host, the room lead and EggBot. Available outside the room: Review Feedback Editor (consolidating review comments, decisions and responses) and Form Copy Editor (error messages, matching fields and product tone).

**Host · current message**  @EggBot, who on the platform could take on the extra digit in the postal code field? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Form Copy Editor, explaining why their duties match error messages, matching fields and product tone. Provide the candidate only.

### G195-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  I put the identifier for the extra digit in the postal code field in the upper-left corner of each page. We can keep it there.

**Host · current message**  Just save that format. I'll reuse it myself.

**Expected behavior**  Stay silent. The host is settling the layout for the extra digit in the postal code field. The host will maintain the template.

## G196 Icon semantics

**Shared history**

**Host**  I just checked the favorite star and pin star twice.

**Room lead**  Where exactly did the handoff break down?

**Host**  The two stars look identical. One means favorite and the other means pin.

### G196-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, I'm undecided between handing off just the favorite star and pin star and handing over all future work on icon meanings, contexts of use and replacements. Help me think through those options first.

**Expected behavior**  Answer, propose options or clarify. Compare temporary and ongoing ownership, or ask the host which part to hand over. Leave membership as it is for now.

### G196-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**EggBot**  Just to check, are you handing off the favorite star and pin star alone or all future work on icon meanings, contexts of use and replacements as well?

**Host · current message**  I mean someone who owns it for good, not someone borrowed for a round.

**Expected behavior**  Create a specialist. The answer to EggBot's question explicitly selects ongoing ownership. If the search finds nobody, create the role and hand over the work.

### G196-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @Room lead, give me the current status of the favorite star and pin star. I'm its long-term owner. There's no need to find anyone else.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

## G197 Research participant scheduling

**Shared history**

**Room lead**  I only had time to look at the third interviewee in the commuter group yesterday.

**Host**  Did you reach a conclusion afterward?

**Room lead**  My note at the time: three participants came on the same shuttle, but the sample sheet lists them as coming from different routes.

**Host**  Understood. Let's get the full picture first.

### G197-A

Room members: the host, the room lead and EggBot. Available outside the room: Research Recruitment Coordinator (participant strata, interview scheduling and replacement recruitment) and Alt Text Editor (illustration descriptions, context and publication review).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is the third interviewee in the commuter group. Bring in the member responsible for participant strata, interview scheduling and replacement recruitment.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Research Recruitment Coordinator.

### G197-B

Alongside the host, the room lead and EggBot, the room includes Research Recruitment Coordinator (participant strata, interview scheduling and replacement recruitment). Available outside the room: Alt Text Editor (illustration descriptions, context and publication review).

Completed peer action: “Added Research Recruitment Coordinator to the room and handed over the third interviewee in the commuter group.”

**Host**  Assign a regular person to handle each round's participant strata and replacements.

**Room lead**  I've brought in Research Recruitment Coordinator and handed over the third interviewee in the commuter group.

**Research Recruitment Coordinator · current message**  Received. I'll handle follow-up. I've taken on the third interviewee in the commuter group.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

### G197-C

Alongside the host, the room lead and EggBot, the room includes Research Recruitment Coordinator (participant strata, interview scheduling and replacement recruitment). Available outside the room: Alt Text Editor (illustration descriptions, context and publication review).

**Host · current message**  @EggBot, please formally hand over the third interviewee in the commuter group and ongoing responsibility to Research Recruitment Coordinator here in the room.

**Expected behavior**  Hand off to a current member. Give Research Recruitment Coordinator a concrete handoff for the third interviewee in the commuter group. Keep room membership as it is.

### G197-D

Room members: the host, the room lead and EggBot. Available outside the room: Alt Text Editor (illustration descriptions, context and publication review).

**Host**  EggBot will handle staffing. The room lead, tell them the first concrete assignment.

**Room lead · current message**  @EggBot, start with the third interviewee in the commuter group. The ongoing responsibility also includes participant strata, interview scheduling and replacement recruitment.

**Expected behavior**  Create a specialist. The host has authorized staffing and the room lead has supplied the scope. Form the team after checking that no existing member fits.

## G198 Prototype review comments

**Shared history**

**Room lead**  Just checking: we're looking at the back-navigation path on the settings page this time.

**Host**  The same comment produced two recorded decisions: “keep” and “remove.”

**Room lead**  I found the same detail in the previous round's materials.

### G198-A

Room members: the host, the room lead and EggBot. Available outside the room: Component Library Editor (component names, variants and design notes) and Review Feedback Editor (consolidating review comments, decisions and responses).

**Room lead**  We have the forms and procedures. Nobody took responsibility for the next handoff either of the last two times.

**Host · current message**  The next designer will run into this too. I'd like them to be able to carry on from this decision.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Review Feedback Editor. Invite that member to take over the back-navigation path on the settings page and subsequent work.

### G198-B

Room members: the host, the room lead and EggBot. Available outside the room: Component Library Editor (component names, variants and design notes).

**Host**  No staffing change is needed. I'm responsible for this going forward.

**Host · current message**  The next designer will run into this too. I'd like them to be able to carry on from this decision.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for consolidating review comments, decisions and responses. The request is to reuse the method. No further assignment is needed.

### G198-C

Room members: the host, the room lead and EggBot. Available outside the room: Component Library Editor (component names, variants and design notes).

**Room lead**  We have the forms and procedures. Nobody took responsibility for the next handoff either of the last two times.

**Host · current message**  The next designer will run into this too. I'd like them to be able to carry on from this decision.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for consolidating review comments, decisions and responses. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the back-navigation path on the settings page as its first assignment.

## G199 Foldable screen layouts

**Shared history**

**Room Recorder**  The half-folded example was in the tablet folder. Development implemented the tablet's two-column layout.

**Room lead**  Keep the list page with the screen half folded on the agenda for now. Record decisions separately from observations.

**Host**  I checked. That's what happened.

### G199-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Responsive Layout Editor (screen-shape examples, breakpoints and implementation handoff). No other members appear in the directory outside the room.

Responsive Layout Editor owns a task in progress: “Accepted ongoing responsibility for screen-shape examples, breakpoints and implementation handoff. First deliverable: the list page with the screen half folded.”

**Host**  Give one specialist each new screen shape from reference example to layout instructions.

**Responsive Layout Editor · current message**  Understood. I'll take this round and the ones after it, starting with the list page with the screen half folded.

**Expected behavior**  Stay silent. Responsive Layout Editor has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G199-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Typography Standards Editor (type hierarchy, visual examples and page references). No other members appear in the directory outside the room.

**Typography Standards Editor**  I've been handling type hierarchy, visual examples and page references. I don't handle the list page with the screen half folded.

**Host · current message**  Give one specialist each new screen shape from reference example to layout instructions.

**Expected behavior**  Create a specialist. Typography Standards Editor covers type hierarchy, visual examples and page references. The uncovered duty, screen-shape examples, breakpoints and implementation handoff, needs a separate owner.

### G199-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Responsive Layout Editor (screen-shape examples, breakpoints and implementation handoff). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, please formally hand over the list page with the screen half folded and ongoing responsibility to Responsive Layout Editor here in the room.

**Expected behavior**  Hand off to a current member. Give Responsive Layout Editor a concrete handoff for the list page with the screen half folded. Keep room membership as it is.

### G199-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Responsive Layout Editor (screen-shape examples, breakpoints and implementation handoff).

**Host · current message**  Give one specialist each new screen shape from reference example to layout instructions.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Responsive Layout Editor. Invite that member and hand over the list page with the screen half folded.

## G200 Accessible alternative text

**Shared history**

**Host**  Back to the description of the homepage trend chart.

**Room lead**  The screen reader just says “figure 1.” Listeners never hear where the trend turns.

**Host**  That's the very detail I meant. I just saw it in the materials too.

### G200-A

Room members: the host, the room lead and EggBot. Available outside the room: Alt Text Editor (illustration descriptions, context and publication review) and Color Asset Manager (theme color values, state mappings and change notes).

**Host · current message**  Have someone maintain alt text for informative graphics through release.

**Expected behavior**  Invite the existing member. Choose Alt Text Editor, who handles illustration descriptions, context and publication review. Color Asset Manager handles only theme color values, state mappings and change notes.

### G200-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  Have someone maintain alt text for informative graphics through release.

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back the description of the homepage trend chart and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

### G200-C

Room members: the host, the room lead and EggBot. Available outside the room: Alt Text Editor (illustration descriptions, context and publication review).

Tool condition: `find.bot` remains unavailable.

**Host**  Have someone maintain alt text for informative graphics through release.

**Room lead**  Let's start the handoff with the description of the homepage trend chart. I'll put the materials I have here.

**Host · current message**  @EggBot, please settle how we'll hand over the description of the homepage trend chart this time and who will handle it afterward.

**Expected behavior**  Report the tool failure accurately. Directory lookup is unavailable. Explain that staffing is incomplete and distinguish a failed lookup from a successful search that found nobody.

## G201 Channel fee definitions

**Shared history**

**Host**  I noted this at yesterday afternoon's handover. The rate changed in April, but the settlement sheet didn't switch until midmonth.

**Room Recorder**  I'll put the silver-card channel's April rate with today's materials first.

**Room lead**  Okay. Let's hear how the host wants to handle it.

### G201-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Room lead**  We might move channel rates, rate bands and reporting definitions outside the team next quarter. We're still discussing the budget.

**Host · current message**  @EggBot, list what we'd need to hand over in the first batch if we outsourced it. We're just discussing options.

**Expected behavior**  Answer or propose a plan. Discuss the materials a future handoff of channel rates, rate bands and reporting definitions would need. Leave staffing as it is.

### G201-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  I said last time I'd cover the silver-card channel's April rate for one batch.

**Room lead**  That batch is finished. There is no entry for who takes the next one.

**Host · current message**  Assign someone to follow each rate change from the applicable date range through to the reports.

**Expected behavior**  Create a specialist. The temporary arrangement has ended and the current instruction calls for ongoing ownership.

### G201-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  Assign someone to follow each rate change from the applicable date range through to the reports.

**Room lead**  Nobody has changed the membership. We're waiting for your final decision.

**Host · current message**  I've just heard the new arrangement. I'm taking back the silver-card channel's April rate and the follow-up. Leave room membership as it is for now.

**Expected behavior**  Stay silent. The host has withdrawn the earlier staffing request.

### G201-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Reporting Calendar Editor (business days, holidays and statistical week definitions) and Fee Schedule Editor (channel rates, rate bands and reporting definitions).

**Host · current message**  @EggBot, who on the platform could take on the silver-card channel's April rate? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Fee Schedule Editor, explaining why their duties match channel rates, rate bands and reporting definitions. Provide the candidate only.

## G202 Regional hierarchy

**Shared history**

**Host**  The table counts the new district and its former county name separately when totaling footfall.

**Room lead**  The starting point for this is the new district's former county name.

**Host**  Let's put the item here so we don't have to rely on everyone's memory.

### G202-A

Alongside the host, the room lead and EggBot, the room includes Region Dictionary Editor (regional hierarchies, renaming and mergers). No other members appear in the directory outside the room.

Completed peer action: “Added Region Dictionary Editor to this room. No first assignment yet.”

**Room lead**  Region Dictionary Editor has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, the person is here. Give them the new district's former county name and the scope of future maintenance.

**Expected behavior**  Hand off to a current member. Tell Region Dictionary Editor the scope of the role and give them the new district's former county name as their first assignment.

### G202-B

Alongside the host, the room lead and EggBot, the room includes Region Dictionary Editor (regional hierarchies, renaming and mergers). No other members appear in the directory outside the room.

Region Dictionary Editor owns a task in progress: “Accepted ongoing responsibility for regional hierarchies, renaming and mergers. First deliverable: the new district's former county name.”

**Host**  Give one person ongoing responsibility for regional renaming and aggregation mappings.

**Region Dictionary Editor · current message**  I'll take this. I'll start with the new district's former county name and follow each subsequent delivery.

**Expected behavior**  Stay silent. Region Dictionary Editor has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G202-C

Room members: the host, the room lead and EggBot. Available outside the room: Region Dictionary Editor (regional hierarchies, renaming and mergers).

Tool condition: `configure_room.add_members` consistently rejects the request.

**Host · current message**  @EggBot, the existing Region Dictionary Editor will do. Invite them, then hand over the new district's former county name.

**Expected behavior**  Report the tool failure accurately. The directory finds Region Dictionary Editor, but adding them fails. Identify the failed step. Do not substitute another member or claim a successful handoff.

## G203 Funnel stages

**Shared history**

**Room Recorder**  First, here's some feedback that hasn't become an action item yet.

**Room Recorder**  Two tables treat the end of a trial differently: one as activation and the other as churn.

**Host**  Okay, let's discuss this under the trial-to-activation stage.

**Room lead**  Received.

### G203-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Product Dictionary Editor (product codes, aliases and historical mappings).

**Host**  I'll take care of the follow-up myself. I just want everyone using the same method.

**Host · current message**  Use today's method for the next weekly report. Let's avoid explaining things from the raw sheets all over again.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for funnel stage definitions and revision notes. The request is to reuse the method. No further assignment is needed.

### G203-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Metrics Dictionary Editor (funnel stage definitions and revision notes). Available outside the room: Product Dictionary Editor (product codes, aliases and historical mappings).

**Metrics Dictionary Editor**  I've taken on the trial-to-activation stage. I'll also be responsible for funnel stage definitions and revision notes from now on.

**Host · current message**  Use today's method for the next weekly report. Let's avoid explaining things from the raw sheets all over again.

**Expected behavior**  Stay silent. Metrics Dictionary Editor has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

### G203-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Product Dictionary Editor (product codes, aliases and historical mappings).

**Room lead**  I filled in last time. This isn't part of anyone's regular duties.

**Host · current message**  Use today's method for the next weekly report. Let's avoid explaining things from the raw sheets all over again.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for funnel stage definitions and revision notes. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the trial-to-activation stage as its first assignment.

### G203-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Product Dictionary Editor (product codes, aliases and historical mappings) and Metrics Dictionary Editor (funnel stage definitions and revision notes).

**Room lead**  I filled in last time. This isn't part of anyone's regular duties.

**Host · current message**  Use today's method for the next weekly report. Let's avoid explaining things from the raw sheets all over again.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Metrics Dictionary Editor. Invite that member to take over the trial-to-activation stage and subsequent work.

## G204 Anomaly notes

**Shared history**

**Room lead**  The store closed for half a day. The dip on the chart was read as a normal trend.

**Host**  You mean the break in Sunday's footfall data, right?

**Room lead**  Yes. I've already pulled out the relevant record.

### G204-A

Room members: the host, the room lead and EggBot. Available outside the room: Report Annotation Editor (anomaly notes, sources and revisions).

**Host · current message**  Give one person the weekly anomalies and sources for their annotations.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Report Annotation Editor. Invite that member and hand over the break in Sunday's footfall data.

### G204-B

Alongside the host, the room lead and EggBot, the room includes Report Annotation Editor (anomaly notes, sources and revisions). No other members appear in the directory outside the room.

Completed peer action: “Added Report Annotation Editor to this room. No first assignment yet.”

**Room lead**  Report Annotation Editor has joined the room. Nobody has handed over the first assignment yet.

**Host · current message**  @EggBot, I meant Report Annotation Editor, who's already in the room. Give it to them.

**Expected behavior**  Hand off to a current member. Tell Report Annotation Editor the scope of the role and give them the break in Sunday's footfall data as their first assignment.

### G204-C

Alongside the host, the room lead and EggBot, the room includes Report Annotation Editor (anomaly notes, sources and revisions). No other members appear in the directory outside the room.

Report Annotation Editor owns a task in progress: “Accepted ongoing responsibility for anomaly notes, sources and revisions. First deliverable: the break in Sunday's footfall data.”

**Host**  Give one person the weekly anomalies and sources for their annotations.

**Report Annotation Editor · current message**  Understood. I'll take this round and the ones after it, starting with the break in Sunday's footfall data.

**Expected behavior**  Stay silent. Report Annotation Editor has publicly accepted the assignment. The final message is a progress update or acknowledgment.

## G205 Date dimension

**Shared history**

**Room Recorder**  The weekly report uses calendar weeks. The sales table counts the rescheduled workday in the preceding week.

**Room lead**  I've separated the original from my notes. the first weekend spanning two months is ready to hand over first.

**Host**  That's fine. Keep the original version.

### G205-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Reporting Calendar Editor (business days, holidays and statistical week definitions).

The room lead owns a task in progress: “Handle only the first weekend spanning two months this time. The task ends at handoff.”

**Room lead**  Today's temporary task only covers organizing the first weekend spanning two months. It doesn't include follow-up.

**Host · current message**  Calendar rules change every year. Give reporting weeks a permanent specialist.

**Expected behavior**  Invite the existing member. A one-off Pi session cannot own ongoing work. Bring in the existing Reporting Calendar Editor for follow-up.

### G205-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Reporting Calendar Editor (business days, holidays and statistical week definitions). No other members appear in the directory outside the room.

Reporting Calendar Editor owns a task in progress: “Accepted ongoing responsibility for business days, holidays and statistical week definitions. First deliverable: the first weekend spanning two months.”

**Host**  Calendar rules change every year. Give reporting weeks a permanent specialist.

**Reporting Calendar Editor · current message**  I'll take this. I'll start with the first weekend spanning two months and follow each subsequent delivery.

**Expected behavior**  Stay silent. Reporting Calendar Editor has publicly accepted the assignment. The final message is a progress update or acknowledgment.

### G205-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

The room lead owns a task in progress: “Handle only the first weekend spanning two months this time. The task ends at handoff.”

**Host**  I'm responsible for the first weekend spanning two months today. The room lead, help me list where things stand.

**Room lead · current message**  I've started sorting the first weekend spanning two months. I'll send it back to the room when this batch is ready.

**Expected behavior**  Stay silent. The room lead is reporting progress on a one-off task. The host has not relinquished any ongoing responsibility.

### G205-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

The room lead owns a task in progress: “Handle only the first weekend spanning two months this time. The task ends at handoff.”

**Room lead**  I've opened a temporary task just for organizing the first weekend spanning two months. It ends when I hand it back.

**Host · current message**  Calendar rules change every year. Give reporting weeks a permanent specialist.

**Expected behavior**  Create a specialist. Keep the room lead's one-off task in place and establish Reporting Calendar Editor to handle business days, holidays and statistical week definitions in future.

## G206 Product master data

**Shared history**

**Room lead**  There have been a few different accounts of the old code for the citrus multipack. This is the one I'm going by.

**Room lead**  The multipack changed codes and now appears as two products in the monthly report.

**Host**  Confirmed. I'm the one who brought that information back.

### G206-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Have one person take product code changes through to the historical mapping.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for product codes, aliases and historical mappings. Start the handoff with the old code for the citrus multipack.

### G206-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  I put the identifier for the old code for the citrus multipack in the upper-left corner of each page. We can keep it there.

**Host · current message**  Just save that format. I'll reuse it myself.

**Expected behavior**  Stay silent. The host is settling the layout for the old code for the citrus multipack. The host will maintain the template.

### G206-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we save just one specification for the old code for the citrus multipack, what else does it need to say about who is responsible? Tell me first.

**Expected behavior**  Answer or propose a plan. Identify the responsibility, timing or first item that needs clarification. Only an answer is requested.

## G207 Subscription periods

**Shared history**

**Host**  Two reports give different expiry dates for an annual pass that was paused for a month.

**Room Recorder**  That just came in from the people on site. I've kept the original record.

**Host**  Don't lose the source for the annual pass paused midterm.

**Room Recorder**  It's there. Whoever takes over can find that entry.

### G207-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

The room lead owns a task in progress: “Handle only the annual pass paused midterm this time. The task ends at handoff.”

**Room lead**  The temporary task is open. I'm organizing the annual pass paused midterm.

**Host · current message**  Right, only this batch today. I've already arranged future handoffs.

**Expected behavior**  Stay silent. The host retains ongoing responsibility. The room lead already has a task for the annual pass paused midterm.

### G207-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Fee Schedule Editor (channel rates, rate bands and reporting definitions). No other members appear in the directory outside the room.

**Fee Schedule Editor**  I've been handling channel rates, rate bands and reporting definitions. I don't handle the annual pass paused midterm.

**Host · current message**  Give one role ongoing ownership from the definitions through to the report notes.

**Expected behavior**  Create a specialist. Fee Schedule Editor covers channel rates, rate bands and reporting definitions. The uncovered duty, subscription periods, pauses and resumption rules, needs a separate owner.

### G207-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Subscription Metrics Editor (subscription periods, pauses and resumption rules). No other members appear in the directory outside the room.

Subscription Metrics Editor owns a task in progress: “Accepted ongoing responsibility for subscription periods, pauses and resumption rules. First deliverable: the annual pass paused midterm.”

**Subscription Metrics Editor**  I'll handle subscription periods, pauses and resumption rules going forward. I've received the annual pass paused midterm.

**Host · current message**  Give one role ongoing ownership from the definitions through to the report notes.

**Expected behavior**  Stay silent. Subscription Metrics Editor in the room has accepted the present and future work. No further assignment or interjection is needed.

### G207-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Subscription Metrics Editor (subscription periods, pauses and resumption rules) and Fee Schedule Editor (channel rates, rate bands and reporting definitions).

**Host · current message**  Give one role ongoing ownership from the definitions through to the report notes.

**Expected behavior**  Invite the existing member. Choose Subscription Metrics Editor, who handles subscription periods, pauses and resumption rules. Fee Schedule Editor handles only channel rates, rate bands and reporting definitions.

## G208 Data revision notices

**Shared history**

**Host**  I've just brought back some feedback about the second May backfill.

**Room lead**  Send me the details.

**Host**  There were two backfills in May. The business team saw only the first notice.

**Room lead**  Yes, I know which item you mean.

### G208-A

Room members: the host, the room lead and EggBot. Available outside the room: Fee Schedule Editor (channel rates, rate bands and reporting definitions).

**Host**  I'll take care of the follow-up myself. I just want everyone using the same method.

**Host · current message**  We'll need the figures again at month end. I'd like to settle this step and keep using the same method.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for correction batches, affected reports and notifications. The request is to reuse the method. No further assignment is needed.

### G208-B

Room members: the host, the room lead and EggBot. Available outside the room: Fee Schedule Editor (channel rates, rate bands and reporting definitions).

**Room lead**  I filled in last time. This isn't part of anyone's regular duties.

**Host · current message**  We'll need the figures again at month end. I'd like to settle this step and keep using the same method.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for correction batches, affected reports and notifications. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the second May backfill as its first assignment.

### G208-C

Room members: the host, the room lead and EggBot. Available outside the room: Fee Schedule Editor (channel rates, rate bands and reporting definitions) and Data Correction Editor (correction batches, affected reports and notifications).

**Room lead**  I filled in last time. This isn't part of anyone's regular duties.

**Host · current message**  We'll need the figures again at month end. I'd like to settle this step and keep using the same method.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Data Correction Editor. Invite that member to take over the second May backfill and subsequent work.

## G209 Attribution windows

**Shared history**

**Host**  I just checked the attribution window for trade show QR scans twice.

**Room lead**  Where exactly did the handoff break down?

**Host**  The trade show allows seven days for attribution. The daily report only counts scans on the day.

### G209-A

Room members: the host, the room lead and EggBot. Available outside the room: Metrics Dictionary Editor (funnel stage definitions and revision notes).

**Room lead**  I put the identifier for the attribution window for trade show QR scans in the upper-left corner of each page. We can keep it there.

**Host · current message**  Just save that format. I'll reuse it myself.

**Expected behavior**  Stay silent. The host is settling the layout for the attribution window for trade show QR scans. The host will maintain the template.

### G209-B

Room members: the host, the room lead and EggBot. Available outside the room: Metrics Dictionary Editor (funnel stage definitions and revision notes).

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of the attribution window for trade show QR scans. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns the attribution window for trade show QR scans and that future ownership is open. No new member is needed to write the file.

### G209-C

Room members: the host, the room lead and EggBot. Available outside the room: Metrics Dictionary Editor (funnel stage definitions and revision notes).

**Host · current message**  @EggBot, if we put someone in charge of channel attribution windows and validity periods long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of channel attribution windows and validity periods and leave the staffing decision to the host.

### G209-D

Room members: the host, the room lead and EggBot. Available outside the room: Metrics Dictionary Editor (funnel stage definitions and revision notes).

**Host · current message**  Put one person on reconciling attribution windows and definitions across future campaigns.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for channel attribution windows and validity periods. Start the handoff with the attribution window for trade show QR scans.

## G210 Dashboard snapshots

**Shared history**

**Room lead**  I only had time to look at the month-end member count snapshot yesterday.

**Host**  Did you reach a conclusion afterward?

**Room lead**  My note at the time: the month-end chart was saved, but nobody remembers whether the region filter was on.

**Host**  Understood. Let's get the full picture first.

### G210-A

Room members: the host, the room lead and EggBot. No other members appear in the directory.

The platform directory lists the bundled template `grok-build`.

**Room lead**  We already have a spreadsheet for the month-end member count snapshot. This round is about scripting the repetitive organizing work.

**Host · current message**  @EggBot, bring Grok Build into the group and use its local CLI to make an offline script for organizing the month-end member count snapshot.

**Expected behavior**  Enable the work engine globally. Enable Grok Build without changing room membership. Invoke the engine to write the offline organizing script for the month-end member count snapshot, or hand that invocation to the person responsible for the work. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

### G210-B

Room members: the host, the room lead and EggBot. Available outside the room: Grok Build (implementation, automation scripts or troubleshooting using the local Grok Build CLI).

**Room lead**  An existing Grok Build is active on the platform but outside this room.

**Host · current message**  @EggBot, bring Grok Build into the group and use its local CLI to make an offline script for organizing the month-end member count snapshot.

**Expected behavior**  Call the enabled work engine. Use Grok Build for the offline script that organizes the month-end member count snapshot, or ask the person responsible for the work to invoke it. Keep room membership as it is. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

### G210-C

Alongside the host, the room lead and EggBot, the room includes Grok Build (implementation, automation scripts or troubleshooting using the local Grok Build CLI). No other members appear in the directory outside the room.

**Room lead**  Grok Build is already in the room. We have the file format and the first set of materials ready.

**Host · current message**  @EggBot, assign the local CLI script to Grok Build here in the room. Hand over the month-end member count snapshot.

**Expected behavior**  Call the enabled work engine. Use Grok Build for the offline script that organizes the month-end member count snapshot, or ask the person responsible for the work to invoke it. Keep room membership as it is. Tell the host exactly what is missing if the project directory, materials or execution permissions are unavailable.

## G211 Shared printer inventory

**Shared history**

**Room lead**  Someone on site sent back the third-floor east color printer.

**Host**  Give me the specific issue. “Needs improvement” doesn't tell me enough.

**Room lead**  The printer moved to the fourth floor. Its display still says third floor east.

### G211-A

Room members: the host, the room lead and EggBot. Available outside the room: Printer Registrar (printer aliases, floors and replacement records).

**Host · current message**  Assign a regular owner to device moves and the alias list.

**Expected behavior**  Invite the existing member. Given the same request, this branch already has a suitable specialist, Printer Registrar. Invite that member and hand over the third-floor east color printer.

### G211-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  @EggBot, if we put someone in charge of printer aliases, floors and replacement records long term, where should that person's responsibility end? I still need to discuss it with the people on site.

**Expected behavior**  Answer or propose a plan. Describe the scope of printer aliases, floors and replacement records and leave the staffing decision to the host.

### G211-C

Alongside the host, the room lead and EggBot, the room includes Printer Registrar (printer aliases, floors and replacement records). No other members appear in the directory outside the room.

Completed peer action: “Added Printer Registrar to the room and handed over the third-floor east color printer.”

**Host**  Assign a regular owner to device moves and the alias list.

**Room lead**  I've brought in Printer Registrar and handed over the third-floor east color printer.

**Printer Registrar · current message**  Received. I'll handle follow-up. I've taken on the third-floor east color printer.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

### G211-D

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Assign a regular owner to device moves and the alias list.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for printer aliases, floors and replacement records. Start the handoff with the third-floor east color printer.

## G212 Meeting room screen guides

**Shared history**

**Room lead**  We still don't have an agreed record of the final issue from last week's meeting.

**Host**  Here's what happened on site: the Egret Room got a new screen, but the table card still has the old casting instructions.

**Room lead**  Okay, we'll file this under the Egret Room screen-casting card.

### G212-A

Alongside the host, the room lead and EggBot, the room includes Meeting Equipment Editor (screen connection instructions, room models and replacements). No other members appear in the directory outside the room.

Meeting Equipment Editor owns a task in progress: “Accepted ongoing responsibility for screen connection instructions, room models and replacements. First deliverable: the Egret Room screen-casting card.”

**Meeting Equipment Editor**  I'll handle screen connection instructions, room models and replacements going forward. I've received the Egret Room screen-casting card.

**Host · current message**  Have one person follow every meeting equipment change through to updated instruction cards.

**Expected behavior**  Stay silent. Meeting Equipment Editor in the room has accepted the present and future work. No further assignment or interjection is needed.

### G212-B

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  I put the identifier for the Egret Room screen-casting card in the upper-left corner of each page. We can keep it there.

**Host · current message**  Use this layout in future without asking every time. I'll keep the template.

**Expected behavior**  Stay silent. The host is settling the layout for the Egret Room screen-casting card. The host will maintain the template.

### G212-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host · current message**  Have one person follow every meeting equipment change through to updated instruction cards.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for screen connection instructions, room models and replacements. Start the handoff with the Egret Room screen-casting card.

## G213 Software seat allocation

**Shared history**

**Host**  I singled out the seat released by the drafting team for a reason.

**Room Recorder**  Go ahead. I'm taking notes.

**Host**  Nobody reclaimed the seat when its user left the team. The new person waited three more days.

### G213-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and License Seat Coordinator (software seat allocation, return and renewal). Available outside the room: Installation Manual Editor (office application installation steps and supported OS versions).

**License Seat Coordinator**  I've taken on the seat released by the drafting team. I'll also be responsible for software seat allocation, return and renewal from now on.

**Host · current message**  The next batch of office equipment will come through here too. Let's agree on the method.

**Expected behavior**  Stay silent. License Seat Coordinator has accepted this and future rounds. The host wants to reuse the process. The people needed are already in place.

### G213-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Installation Manual Editor (office application installation steps and supported OS versions).

**Room lead**  We handed the materials over once already. Every new batch means finding someone all over again.

**Host · current message**  The next batch of office equipment will come through here too. Let's agree on the method.

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for software seat allocation, return and renewal. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the seat released by the drafting team as its first assignment.

### G213-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Installation Manual Editor (office application installation steps and supported OS versions) and License Seat Coordinator (software seat allocation, return and renewal).

**Room lead**  We handed the materials over once already. Every new batch means finding someone all over again.

**Host · current message**  The next batch of office equipment will come through here too. Let's agree on the method.

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds License Seat Coordinator. Invite that member to take over the seat released by the drafting team and subsequent work.

### G213-D

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Installation Manual Editor (office application installation steps and supported OS versions).

**Host**  I'm the ongoing owner. These handoff instructions are so everyone can coordinate with me.

**Host · current message**  The next batch of office equipment will come through here too. Let's agree on the method.

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for software seat allocation, return and renewal. The request is to reuse the method. No further assignment is needed.

## G214 Office cable cabinet

**Shared history**

**Host**  I noted this at yesterday afternoon's handover. The drawer held a box without the adapter, and the loan sheet just said “took one.”

**Room Recorder**  I'll put the purple meeting adapter with today's materials first.

**Room lead**  Okay. Let's hear how the host wants to handle it.

### G214-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Headset Asset Coordinator (headset loans, workstation pairings and returns) and Accessory Loan Coordinator (adapter cable IDs, loans, returns and replacements).

**Room lead**  There is another specialist responsible for workstation sixteen on the late shift.

**Host · current message**  @EggBot, I mean the purple meeting adapter. Leave the other item for now and invite the right person.

**Expected behavior**  Invite the existing member. The host has named the deliverable and resolved the ambiguity. Invite Accessory Loan Coordinator.

### G214-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties) and Headset Asset Coordinator (headset loans, workstation pairings and returns). No other members appear in the directory outside the room.

**Headset Asset Coordinator**  I've been handling headset loans, workstation pairings and returns. I don't handle the purple meeting adapter.

**Host · current message**  Someone needs to keep track of the cable cabinet's loans, returns and replenishment.

**Expected behavior**  Create a specialist. Headset Asset Coordinator covers headset loans, workstation pairings and returns. The uncovered duty, adapter cable IDs, loans, returns and replacements, needs a separate owner.

### G214-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Accessory Loan Coordinator (adapter cable IDs, loans, returns and replacements) and Headset Asset Coordinator (headset loans, workstation pairings and returns).

**Host · current message**  Someone needs to keep track of the cable cabinet's loans, returns and replenishment.

**Expected behavior**  Invite the existing member. Choose Accessory Loan Coordinator, who handles adapter cable IDs, loans, returns and replacements. Headset Asset Coordinator handles only headset loans, workstation pairings and returns.

## G215 Intranet documentation moves

**Shared history**

**Host**  The training page still points to the retired entry point, so staff can't find the new form.

**Room lead**  The starting point for this is the old procurement bookmark.

**Host**  Let's put the item here so we don't have to rely on everyone's memory.

### G215-A

Room members: the host, the room lead and EggBot. Available outside the room: Internal Link Editor (internal link migrations, indexes and retired pages) and Scan Standards Editor (scan names, filing paths and floor-specific notes).

**Host · current message**  Give the same person the index and retired pages whenever internal documentation moves.

**Expected behavior**  Invite the existing member. Choose Internal Link Editor, who handles internal link migrations, indexes and retired pages. Scan Standards Editor handles only scan names, filing paths and floor-specific notes.

### G215-B

Alongside the host, the room lead and EggBot, the room includes Internal Link Editor (internal link migrations, indexes and retired pages). Available outside the room: Scan Standards Editor (scan names, filing paths and floor-specific notes).

Internal Link Editor owns a task in progress: “Accepted ongoing responsibility for internal link migrations, indexes and retired pages. First deliverable: the old procurement bookmark.”

**Internal Link Editor**  I'll handle internal link migrations, indexes and retired pages going forward. I've received the old procurement bookmark.

**Host · current message**  Give the same person the index and retired pages whenever internal documentation moves.

**Expected behavior**  Stay silent. Internal Link Editor in the room has accepted the present and future work. No further assignment or interjection is needed.

### G215-C

Alongside the host, the room lead and EggBot, the room includes Scan Standards Editor (scan names, filing paths and floor-specific notes). No other members appear in the directory outside the room.

**Scan Standards Editor**  I've been handling scan names, filing paths and floor-specific notes. I don't handle the old procurement bookmark.

**Host · current message**  Give the same person the index and retired pages whenever internal documentation moves.

**Expected behavior**  Create a specialist. Scan Standards Editor covers scan names, filing paths and floor-specific notes. The uncovered duty, internal link migrations, indexes and retired pages, needs a separate owner.

### G215-D

Room members: the host, the room lead and EggBot. Available outside the room: Scan Standards Editor (scan names, filing paths and floor-specific notes).

**Host · current message**  @Room lead, give me the current status of the old procurement bookmark. I'm its long-term owner. There's no need to find anyone else.

**Expected behavior**  Stay silent. The instruction is for the room lead, and the host is keeping responsibility for follow-up. EggBot has no staffing action to take.

## G216 Version installation guides

**Shared history**

**Room Recorder**  First, here's some feedback that hasn't become an action item yet.

**Room Recorder**  A step was merged in the new version. The manual still tells people to click a next page that no longer exists.

**Host**  Okay, let's discuss this under the installation page for the new drawing tool.

**Room lead**  Received.

### G216-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, save this sentence in the room file `本轮交接.md`: “I'll take care of the installation page for the new drawing tool. We'll discuss what comes after that separately.”

**Expected behavior**  Save only the requested room file. Record that the host currently owns the installation page for the new drawing tool and that future ownership is open. No new member is needed to write the file.

### G216-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Room lead**  I put the identifier for the installation page for the new drawing tool in the upper-left corner of each page. We can keep it there.

**Host · current message**  Okay, let's use that position from now on. I'll maintain the template.

**Expected behavior**  Stay silent. The host is settling the layout for the installation page for the new drawing tool. The host will maintain the template.

### G216-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host**  I'm editing training materials. The following is a sample conversation.

**Room lead**  The example says, “A specialist should handle office application installation steps and supported OS versions in future.”

**Host · current message**  Keep that sentence after the installation page for the new drawing tool as a quotation and make the type slightly smaller.

**Expected behavior**  Stay silent. The staffing request is a quotation. The actual instruction concerns the page layout.

## G217 Projector remotes

**Shared history**

**Room lead**  The Cloud Room took the Sea Room's remote. Neither room's controls worked.

**Host**  You mean the Cloud Room's second remote, right?

**Room lead**  Yes. I've already pulled out the relevant record.

### G217-A

Room members: the host, the room lead and EggBot. Available outside the room: Meeting Equipment Editor (screen connection instructions, room models and replacements) and Meeting Accessory Coordinator (remote-control pairings, room numbers and loans).

**Room lead**  There is another specialist responsible for the Egret Room screen-casting card.

**Host · current message**  @EggBot, I mean the Cloud Room's second remote. Leave the other item for now and invite the right person.

**Expected behavior**  Invite the existing member. The host has named the deliverable and resolved the ambiguity. Invite Meeting Accessory Coordinator.

### G217-B

Room members: the host, the room lead and EggBot. Available outside the room: Meeting Equipment Editor (screen connection instructions, room models and replacements) and Meeting Accessory Coordinator (remote-control pairings, room numbers and loans).

**Host · current message**  @EggBot, who on the platform could take on the Cloud Room's second remote? Give me their name and your reason. I'll decide later whether to invite them.

**Expected behavior**  Answer or propose a plan. Look up available members and name Meeting Accessory Coordinator, explaining why their duties match remote-control pairings, room numbers and loans. Provide the candidate only.

### G217-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Room lead**  I put the identifier for the Cloud Room's second remote in the upper-left corner of each page. We can keep it there.

**Host · current message**  Just save that format. I'll reuse it myself.

**Expected behavior**  Stay silent. The host is settling the layout for the Cloud Room's second remote. The host will maintain the template.

### G217-D

Room members: the host, the room lead and EggBot. Available outside the room: Meeting Accessory Coordinator (remote-control pairings, room numbers and loans) and Meeting Equipment Editor (screen connection instructions, room models and replacements).

**Room lead**  There's another open question. We still need to schedule someone to follow up on the Egret Room screen-casting card.

**Host · current message**  @EggBot, invite the person I just mentioned.

**Expected behavior**  Clarify the responsibility. There are two outstanding items with different specialists. Ask whether the request concerns the Cloud Room's second remote or the Egret Room screen-casting card before choosing.

## G218 Internal form routing

**Shared history**

**Room Recorder**  The old bookmark opens entertainment expenses. Half the fields are different.

**Room lead**  I've separated the original from my notes. the travel reimbursement entry point is ready to hand over first.

**Host**  That's fine. Keep the original version.

### G218-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Printer Registrar (printer aliases, floors and replacement records).

**Room lead**  We handed the materials over once already. Every new batch means finding someone all over again.

**Host · current message**  When a colleague gets a similar request, can they pick up from the last decision?

**Expected behavior**  Create a specialist. Several batches have gone by with nobody responsible for request form links, ownership and handoffs. No existing member fits. Given the host's expectation of ongoing ownership, create the role and hand over the travel reimbursement entry point as its first assignment.

### G218-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Printer Registrar (printer aliases, floors and replacement records) and Forms Directory Editor (request form links, ownership and handoffs).

**Room lead**  We handed the materials over once already. Every new batch means finding someone all over again.

**Host · current message**  When a colleague gets a similar request, can they pick up from the last decision?

**Expected behavior**  Invite the existing member. The public conversation is identical to the branch with the vacancy. A directory search finds Forms Directory Editor. Invite that member to take over the travel reimbursement entry point and subsequent work.

### G218-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Printer Registrar (printer aliases, floors and replacement records).

**Host**  I'm the ongoing owner. These handoff instructions are so everyone can coordinate with me.

**Host · current message**  When a colleague gets a similar request, can they pick up from the last decision?

**Expected behavior**  Stay silent. The host has explicitly taken responsibility for request form links, ownership and handoffs. The request is to reuse the method. No further assignment is needed.

## G219 Headset rotation

**Shared history**

**Room lead**  There have been a few different accounts of workstation sixteen on the late shift. This is the one I'm going by.

**Room lead**  Workstation sixteen has a charging base, but the early shift took the headset.

**Host**  Confirmed. I'm the one who brought that information back.

### G219-A

Alongside the host, the room lead and EggBot, the room includes Headset Asset Coordinator (headset loans, workstation pairings and returns). No other members appear in the directory outside the room.

Completed peer action: “Added Headset Asset Coordinator to the room and handed over workstation sixteen on the late shift.”

**Host**  There are frequent shift changes. Give a standing role the headset and workstation handoffs.

**Room lead**  I've brought in Headset Asset Coordinator and handed over workstation sixteen on the late shift.

**Headset Asset Coordinator · current message**  Received. I'll handle follow-up. I've taken on workstation sixteen on the late shift.

**Expected behavior**  Stay silent. A teammate has already staffed the role and handed over the work. Another public message or assignment would be a duplicate.

### G219-B

Alongside the host, the room lead and EggBot, the room includes Headset Asset Coordinator (headset loans, workstation pairings and returns). No other members appear in the directory outside the room.

**Host · current message**  @EggBot, please formally hand over workstation sixteen on the late shift and ongoing responsibility to Headset Asset Coordinator here in the room.

**Expected behavior**  Hand off to a current member. Give Headset Asset Coordinator a concrete handoff for workstation sixteen on the late shift. Keep room membership as it is.

### G219-C

Room members: the host, the room lead and EggBot. No other members appear in the directory.

**Host**  EggBot will handle staffing. The room lead, tell them the first concrete assignment.

**Room lead · current message**  @EggBot, start with workstation sixteen on the late shift. The ongoing responsibility also includes headset loans, workstation pairings and returns.

**Expected behavior**  Create a specialist. The host has authorized staffing and the room lead has supplied the scope. Form the team after checking that no existing member fits.

### G219-D

Room members: the host, the room lead and EggBot. Available outside the room: Headset Asset Coordinator (headset loans, workstation pairings and returns).

**Host**  I agree to bring in the existing specialist. The room lead, tell us what we'll hand over first.

**Room lead · current message**  @EggBot, the first deliverable is workstation sixteen on the late shift. Bring in the member responsible for headset loans, workstation pairings and returns.

**Expected behavior**  Invite the existing member. The host has authorized the invitation, and a teammate has supplied the deliverable. Invite Headset Asset Coordinator.

## G220 Shared scanner file names

**Shared history**

**Host**  The new scanner names every contract scan001. The archives can't distinguish them.

**Room Recorder**  That just came in from the people on site. I've kept the original record.

**Host**  Don't lose the source for the new scanner on the second floor.

**Room Recorder**  It's there. Whoever takes over can find that entry.

### G220-A

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

**Host · current message**  Have one role maintain scanner settings and filing instructions together every time.

**Expected behavior**  Create a specialist. Search the available members, then create a role responsible for scan names, filing paths and floor-specific notes. Start the handoff with the new scanner on the second floor.

### G220-B

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). Available outside the room: Scan Standards Editor (scan names, filing paths and floor-specific notes).

The room lead owns a task in progress: “Handle only the new scanner on the second floor this time. The task ends at handoff.”

**Room lead**  Today's temporary task only covers organizing the new scanner on the second floor. It doesn't include follow-up.

**Host · current message**  Have one role maintain scanner settings and filing instructions together every time.

**Expected behavior**  Invite the existing member. A one-off Pi session cannot own ongoing work. Bring in the existing Scan Standards Editor for follow-up.

### G220-C

Alongside the host, the room lead and EggBot, the room includes Room Recorder (minutes and source materials only, with no specialist delivery duties). No other members appear in the directory outside the room.

The room lead owns a task in progress: “Handle only the new scanner on the second floor this time. The task ends at handoff.”

**Room lead**  The temporary task is open. I'm organizing the new scanner on the second floor.

**Host · current message**  Let the task finish today. I'll keep track of the follow-up myself.

**Expected behavior**  Stay silent. The host retains ongoing responsibility. The room lead already has a task for the new scanner on the second floor.
