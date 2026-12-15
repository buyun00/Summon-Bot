English | [简体中文](MONOLITH_SPLIT_BLUEPRINT.zh-CN.md)

# Behavior-preserving split blueprints for the four chat source files

Line numbers refer to `34f2d45` (0.8.5, build 237). Each table follows the current source order. Each numbered sequence runs from the lowest to the highest risk of changing what users see. Arrows point from a caller to its dependency. The proposed filenames describe the physical boundaries of these four designs.

## [T6-01] Web chat, rendering and room synchronization

[web/frontend/app.js](../web/frontend/app.js)

### Original line ranges and current modules

The table retains the original ranges and links to the extracted code. The [entry point](../web/frontend/app.js) now wires [shared callbacks](../web/frontend/app/commands.js) before installing listeners and starting synchronization. The [dispatcher](../web/frontend/app/dispatch.js) looks up handlers by action name. Web and Relay share a [static asset list](../web/backend/frontend-assets.mjs). The coupling analysis and sequence below preserve the original design for reference.

| Original lines | Current modules | Responsibility |
| --- | --- | --- |
| 1–497 | [appearance](../web/frontend/app/appearance.js) · [settings](../web/frontend/app/settings.js) | DOM access, theme, display scale, server preferences and settings dialogs |
| 498–598 | [dom](../web/frontend/app/dom.js) · [state](../web/frontend/app/state.js) | Escaping, icons, labels, shared `state` and `ui`, desktop update event |
| 599–875 | [attachments](../web/frontend/app/attachments.js) · [outbox](../web/frontend/app/outbox.js) | Attachment drafts, optimistic messages, outbox, receipts and work state |
| 876–1231 | [modals](../web/frontend/app/modals.js) · [client](../web/frontend/app/client.js) · [scroll](../web/frontend/app/scroll.js) · [render](../web/frontend/app/render.js) | Dialogs, transport, scroll anchoring, focus and the render pass |
| 1232–1603 | [sync](../web/frontend/app/sync.js) · [room-data](../web/frontend/app/room-data.js) · [session](../web/frontend/app/session.js) | Handshake, SSE, room snapshots, history pagination, generations and session cache |
| 1604–2461 | [navigation](../web/frontend/app/navigation.js) · [room-editor](../web/frontend/app/room-editor.js) · [references](../web/frontend/app/references.js) | Navigation, group drafts, member and file editors, references and rejected-send restoration |
| 2462–3484 | [dispatch](../web/frontend/app/dispatch.js) · [editor-events](../web/frontend/app/editor-events.js) · [forms](../web/frontend/app/forms.js) | `act`, menus, delegated events, IME, file drops and form submission |
| 3485–4320 | [avatars](../web/frontend/app/avatars.js) · [profile](../web/frontend/app/profile.js) · [sidebar](../web/frontend/app/sidebar.js) · [webhooks](../web/frontend/webhooks.js) | Icon overrides, avatars, profiles, webhooks, read markers and sidebar |
| 4321–5194 | [message-parts](../web/frontend/app/message-parts.js) · [prompt-card](../web/frontend/app/prompt-card.js) · [messages](../web/frontend/app/messages.js) | Rich text, references, prompt cards, pending dock, receipts, rows and group-draft preview |
| 5195–6034 | [chat](../web/frontend/app/chat.js) · [work-state](../web/frontend/app/work-state.js) · [execution-drawer](../web/frontend/app/execution-drawer.js) · [composer](../web/frontend/app/composer.js) | Chat layout, activity, task selection and drawers, timers, swipes and composer |
| 6035–6372 | [room-details](../web/frontend/app/room-details.js) · [avatars](../web/frontend/app/avatars.js) | Detail views, avatar editing and change events |
| 6373–6548 | [viewport](../web/frontend/app/viewport.js) · [presence](../web/frontend/app/presence.js) | Viewport, startup, connectivity and persistence |

### Shared state and coupled calls

Shared state lives at 578–593. Reply writes `ui.draftReplies[roomId]` and the task action writes `draftTaskByRoom` (2742–2761). `submitRoomMessage` puts both IDs in one queued send with its `clientId` before clearing the draft (3463–3479). A retry first checks that ID's receipt in the original room (813–829). `clientSessionSnapshot` persists the message reply. The task anchor lives in memory (1509–1516). These four sites determine what one submission sends and what a room switch restores.

`render` coordinates session persistence, IME composition, focus and scroll (1166–1208). `loadCurrent` uses `navigationSeq`, per-room `roomReadSeq` and the history generation to discard stale results (1383–1410, 1471–1506). Giving individual views these writes or effects could interrupt composition, replace the new room with the previous one or duplicate a send.

### Module boundaries and extraction order

1. **Low** Move `esc` and `richText → linkifyPlain → safeHref` into `chat-rich-text.js` (498, 4321–4366) with the same escaping and HTML. The base icons and the later `Object.assign(icons, …)` overrides share one table and retain their order at 498 and 3486.
2. **Medium** Have `settings-view.js`, `sidebar-view.js` and `chat-timeline.js` use the entry point's current values to produce the same HTML and `data-action` values. `act` dispatches clicks and the canvas reads `canvasOverviewContext` (195, 1158, 2462, 4193, 5085).
3. **Medium–high** Use `chat-composer.js → existing send action → room-outbox.js → api`. The composer and pending dock read the task, work state and anchors from one room snapshot. One outbox owns queueing, receipt lookup, submission and rejected-send restoration. Individual anchor cancellation keeps its existing focus action (2443, 4704, 5940–6025).
4. **High** Let `room-sync.js → api + SummonCache` own the handshake, SSE, request sequences, snapshots and restoration. The entry point keeps one `state/ui`, its event subscriptions and the render callback. Startup remains `restoreCachedState → refresh` (1251, 6441–6453, 6529–6535). Deferred scripts load in dependency order with `clients.js` after the entry point. Each new script needs a URL, file and MIME entry on both the local Web and Hub servers or it can return 404 on one of them.

Related entry points · [HTML L36](../web/frontend/index.html#L36) · [Web](../web/backend/server.mjs#L246) · [Relay](../relay/src/server.mjs#L150)

## [T6-02] The Cybercab stylesheet cascade

[web/frontend/cybercab.css](../web/frontend/cybercab.css)

### Current source map

| Lines | Responsibility |
| --- | --- |
| [1–227](../web/frontend/cybercab.css#L1-L227) | Light tokens, `html.dark` overrides, avatars and wordmark |
| [228–457](../web/frontend/cybercab.css#L228-L457) | Sidebar and floating header |
| [458–741](../web/frontend/cybercab.css#L458-L741) | Timeline, quotes, receipts and cards |
| [742–1300](../web/frontend/cybercab.css#L742-L1300) | Composer, mentions, reply glow, work strip and drawer |
| [1301–1724](../web/frontend/cybercab.css#L1301-L1724) | Task steps and controls, with avatar cropping and webhook rules at 1429–1501 |
| [1725–2094](../web/frontend/cybercab.css#L1725-L2094) | Details, administration, model and usage pages, dialogs and desktop overrides |
| [2095–2273](../web/frontend/cybercab.css#L2095-L2273) | Pinned shelf, directory, compact menus and timestamps |
| [2274–2493](../web/frontend/cybercab.css#L2274-L2493) | Chat lane, collapsed sidebar, 820px breakpoint and model/usage overrides |
| [2494–2779](../web/frontend/cybercab.css#L2494-L2779) | Prompt cards and pending execution input |
| [2780–3005](../web/frontend/cybercab.css#L2780-L3005) | New-group draft |
| [3006–3476](../web/frontend/cybercab.css#L3006-L3476) | Settings shell, updates and embedded model pages |
| [3477–4134](../web/frontend/cybercab.css#L3477-L4134) | Canvas, nodes, inspector and local media queries |
| [4135–4426](../web/frontend/cybercab.css#L4135-L4426) | Message details, handoffs, drawer footer, prompt dock, badges and jump highlights |

### Shared state and coupled calls

`.reply-quote` takes its structure from lines 197–199 of `group-chat.css` and its bubble colors from 511–530 of Cybercab. `.composer-wrap` gets its initial spacing at 743–748 and later uses `--chat-lane` and `--chat-edge` around 2289. Changing the order of equal-specificity rules can change the narrow-screen gutters.

JS sets `is-awaiting-reply` on the wrapper and shell and `has-context` on the shell (`app.js` 6019–6024). `@property --reply-glow-angle`, keyframes, dark and focus pseudo-elements, reduced-motion rules (816–967) and the 640px quote layout (1081–1085) apply to the same composer. Later overrides must still win when a quoted draft has focus.

### Module boundaries and extraction order

1. **Low** Place `cybercab-canvas.css` at the current slot for 3477–4134, including the inspector breakpoint at 4120. It consumes theme tokens and the `cv-*` classes from `canvas-overview.js`. Message details beginning at 4135 belong to the trailing rules.
2. **Medium** Give prompt cards (2494–2779), group draft (2780–3005) and settings (3006–3476) one contiguous slot each. Keep the theme, sidebar, messages, details, menus and trailing rules at their table positions. View styles consume the theme tokens. Menu overrides (2139–2149) and narrow-screen overrides (2368–2382) keep their positions.
3. **High** Preserve the interleaved rules in the composer and work strip (742–1724), followed later by the lane and responsive overrides (2274–2493). The browser loads `typography.css → Cybercab sections in original line order → hub.css`. Risk determines which section to extract first. The cascade determines the order of the stylesheet links. The HTML paths must resolve in both servers' asset registrations.

Related entry points · [Base L197](../web/frontend/group-chat.css#L197) · [DOM](../web/frontend/app/composer.js#L373) · [Canvas L534](../web/frontend/canvas-overview.js#L534) · [HTML L24](../web/frontend/index.html#L24) · [CSS](../web/backend/frontend-assets.mjs)

## [T6-03] Compose lifetimes on the Android chat screen

[android/app/src/main/java/org/lin0/relay/ChatScreen.kt](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt)

### Current source map

| Lines | Responsibility |
| --- | --- |
| [1–176](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L1-L176) | Imports, activity types and formatting |
| [177–395](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L177-L395) | Room projection, selected task, drafts, pending items, attachment pickers and scroll effects |
| [396–554](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L396-L554) | Timeline `LazyColumn`, rows and header |
| [555–618](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L555-L618) | Bottom overlay, scroll-to-bottom button and measured composer height |
| [619–1180](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L619-L1180) | Task plan and execution drawers |
| [1181–1421](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L1181-L1421) | Activity ticker, task pager and work strip |
| [1422–1618](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L1422-L1618) | Suspended work and prompt dock, attachments, draft tokens and read-only state |
| [1619–1813](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L1619-L1813) | Inline message and task anchors, waiting glow, cancellation and send |
| [1814–1868](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L1814-L1868) | Details, references and stop confirmation |
| [1869–2036](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L1869-L2036) | Draft chips, paragraphs, links and code blocks |
| [2037–2431](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L2037-L2431) | Message rows and attachments |
| [2432–2827](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L2432-L2827) | Message and execution prompt cards |
| [2828–2888](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt#L2828-L2888) | Waiting-border drawing |

### Shared state and coupled calls

`MainActivity.kt` enters `ChatScreen` at line 178. Lines 217–224 own `selectedTaskId`, derive `selectedTask` and correct the selection when a task disappears. Two `LaunchedEffect` blocks synchronize that ID with `HorizontalPager` in both directions (1199–1218). Commit `39de4c8` corrected a duplicate `selectedTask` declaration. A pager, drawer or composer with its own selection could display task B while acting on task A.

`SummonStore` owns drafts by `roomID`. Sending increments `sentRevision` (1794–1796). `nearBottom`, list state and the room/message effects (370–395) govern scrolling. `stableListID` (455) anchors rows and `onSizeChanged` (593) supplies bottom clearance. `MessagePromptCard` has separate instances in the dock (1536) and history (2265). Local choices are keyed by message or request identity (2451–2453, 2692–2694). Moving screen effects into a drawer could pull someone reading history back to the bottom.

### Module boundaries and extraction order

1. **Low** Move paragraphs, links and code blocks to `ChatMessageContent.kt` and border drawing to `ChatReplyGlow.kt`, using their current inputs and theme. Give cross-file entry points `internal` visibility and keep parser internals with the content component.
2. **Medium** Use `ChatMessageRow.kt → content, attachments, ChatPromptCards.kt`. The dock also uses the prompt cards, preserving Compose identity at each call site. Execution cards pass the original `request_id` and control version to Store (2039, 2687 and `Store.kt` 1105).
3. **Medium–high** Give `ChatWorkPanel.kt` the selected task and the selection, stop and anchor callbacks. Give `ChatComposer.kt` the same selection, room draft, waiting state, attachment picker and send action. Both consume screen-owned values. Store serializes `reply_to` and `task_id` (`Store.kt` 1041–1056, 1170–1172).
4. **High** Use `ChatScreen → timeline, work panel, composer`. Keep the navigation signature, room entry and exit, activity-result launchers, list state, bottom height and send-triggered scrolling on the screen. The timeline takes the original `LazyListState` and bottom inset. The parent composition retains the original effect keys and lifetimes.

Related entry points · [MainActivity.kt L178](../android/app/src/main/java/org/lin0/relay/MainActivity.kt#L178) · [Store.kt L1041](../android/app/src/main/java/org/lin0/relay/Store.kt#L1041) · [Store.kt L1105](../android/app/src/main/java/org/lin0/relay/Store.kt#L1105) · [Store.kt L1170](../android/app/src/main/java/org/lin0/relay/Store.kt#L1170)

## [T6-04] SwiftUI view identity and Store on iOS

[ios/Summon/Views/ChatView.swift](../ios/Summon/Views/ChatView.swift)

### Current source map

| Lines | Responsibility |
| --- | --- |
| [1–218](../ios/Summon/Views/ChatView.swift#L1-L218) | Screen environment and state, activity, pending-item and handoff projections |
| [219–360](../ios/Summon/Views/ChatView.swift#L219-L360) | Row grouping, stable IDs, scrolling and jump targets |
| [361–441](../ios/Summon/Views/ChatView.swift#L361-L441) | Page shell, toolbar, importer, sheets and room lifecycle |
| [442–791](../ios/Summon/Views/ChatView.swift#L442-L791) | Task ordering, steps and plan drawer |
| [792–1088](../ios/Summon/Views/ChatView.swift#L792-L1088) | Task summaries, paging and execution drawer |
| [1089–1139](../ios/Summon/Views/ChatView.swift#L1089-L1139) | Pending prompt dock |
| [1140–1539](../ios/Summon/Views/ChatView.swift#L1140-L1539) | Composer, both anchors, draft controls, send and file/photo staging |
| [1540–1851](../ios/Summon/Views/ChatView.swift#L1540-L1851) | Button style, collapsible handoffs, message rows and context menu |
| [1852–2045](../ios/Summon/Views/ChatView.swift#L1852-L2045) | Segments, main-actor cache, send progress and code blocks |
| [2046–2092](../ios/Summon/Views/ChatView.swift#L2046-L2092) | Attachment preview and sharing |
| [2093–2339](../ios/Summon/Views/ChatView.swift#L2093-L2339) | Message prompt card |
| [2340–2446](../ios/Summon/Views/ChatView.swift#L2340-L2446) | Execution prompt card |
| [2447–2495](../ios/Summon/Views/ChatView.swift#L2447-L2495) | Waiting glow and reduced motion |

### Shared state and coupled calls

`ConversationListView.swift` enters `ChatView` at line 507. The screen reads `SummonStore` from the environment and binds `draftText` to the room draft. It owns `@FocusState composing`, `nearBottom`, `userScrolling`, `sentRevision` and `selectedTaskID`. Reply sets the message ID and focuses the composer (248–254). The scroll proxy observes the send revision, focus and last message identity (290–315). The task pager writes to the same selection through a `Binding` (927–939). Duplicated state can send a reader to the wrong scroll position or associate input with the wrong task.

File and photo staging rechecks connection settings after `await` and uses the captured room ID (1502–1536). The shared `MessageContentCache` is `@MainActor` (1910–1932). Moving staging into a transient view or looking up the destination room again can attach a file to a different draft.

### Module boundaries and extraction order

1. **Low** Group `MessageSegment`, `MessageContentCache`, `MessageContentView` and `CodeBlockCard` in `ChatMessageContent.swift`. Keep the cache's actor, capacity and parsing rules. `AwaitingReplyGlowOverlay` is a leaf that takes its current colors and `reduceMotion` and retains its drawing clock (1852, 2474–2492).
2. **Medium** Use `ChatMessageRow.swift → content, attachments, prompt cards, handoff views`. `ChatPromptCards.swift` serves both the dock and the history row (1126, 1767–1770). Retain `stableListID` and the owning views' choice, download and error state. `AttachmentRow` keeps its module visibility. Expose the initializers used across files (1598, 2046).
3. **Medium–high** Give `ChatTaskPanel.swift` the selected task binding and existing actions. `ChatComposer.swift` takes draft and focus bindings plus file-picker and send callbacks. Child view inputs define the boundary, leaving `private` state on its owner. Store keeps draft persistence and `reply_to` and `task_id` encoding (1327–1335 and `SummonStore.swift` 1062–1077, 1195–1196).
4. **High** Use `ChatView → timeline, task panel, composer`. Keep `ScrollViewReader` with its observers. The same page owns `.safeAreaInset`, `.task(id: roomID)`, `onDisappear`, the importer and sheets (361–441). Xcode already includes the synchronized `Summon` source group in the target (`project.pbxproj` 24–32, 77–79).

Related entry points · [ConversationListView.swift L507](../ios/Summon/Views/ConversationListView.swift#L507) · [SummonStore.swift L1062](../ios/Summon/Store/SummonStore.swift#L1062) · [SummonStore.swift L1195](../ios/Summon/Store/SummonStore.swift#L1195) · [project.pbxproj L24](../ios/Summon.xcodeproj/project.pbxproj#L24) · [project.pbxproj L77](../ios/Summon.xcodeproj/project.pbxproj#L77)
