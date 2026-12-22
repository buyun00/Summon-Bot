English | [简体中文](CLIENT_ARCHITECTURE.zh-CN.md)

# Chat client architecture

A user can send a message and switch rooms while an attachment is importing and an earlier network response is in flight. State that spans components or asynchronous work belongs to the screen or store. Message rows and cards can then focus on rendering. The following boundaries follow those interactions.

## Preserving a send across Web and desktop

The reply target and task reference travel in one outbox entry. The queue uses `clientId` to connect optimistic rendering, retries and receipts. Letting individual rows clear drafts could drop a reference on redraw. Navigation and read generations keep a late snapshot from taking over the newly selected room.

The [entry point](../web/frontend/app.js) wires shared state and callbacks. Rendering coordinates composition, focus and scrolling. [Room canvases](ROOM_CANVAS.md) reach the same composer through host actions.

| Modules | Responsibility |
| --- | --- |
| [appearance](../web/frontend/app/appearance.js) · [settings](../web/frontend/app/settings.js) | DOM access, theme, display scale, server preferences and settings dialogs |
| [dom](../web/frontend/app/dom.js) · [state](../web/frontend/app/state.js) | Escaping, icons, labels, shared `state` and `ui`, desktop update event |
| [attachments](../web/frontend/app/attachments.js) · [outbox](../web/frontend/app/outbox.js) | Attachment drafts, optimistic messages, outbox, receipts and work state |
| [modals](../web/frontend/app/modals.js) · [client](../web/frontend/app/client.js) · [scroll](../web/frontend/app/scroll.js) · [render](../web/frontend/app/render.js) | Dialogs, transport, scroll anchoring, focus and the render pass |
| [sync](../web/frontend/app/sync.js) · [room-data](../web/frontend/app/room-data.js) · [session](../web/frontend/app/session.js) | Handshake, SSE, room snapshots, history pagination, generations and session cache |
| [navigation](../web/frontend/app/navigation.js) · [room-editor](../web/frontend/app/room-editor.js) · [references](../web/frontend/app/references.js) | Navigation, group drafts, member and file editors, references and rejected-send restoration |
| [dispatch](../web/frontend/app/dispatch.js) · [editor-events](../web/frontend/app/editor-events.js) · [forms](../web/frontend/app/forms.js) | `act`, menus, delegated events, IME, file drops and form submission |
| [avatars](../web/frontend/app/avatars.js) · [profile](../web/frontend/app/profile.js) · [sidebar](../web/frontend/app/sidebar.js) · [webhooks](../web/frontend/webhooks.js) | Icon overrides, avatars, profiles, webhooks, read markers and sidebar |
| [message-parts](../web/frontend/app/message-parts.js) · [prompt-card](../web/frontend/app/prompt-card.js) · [messages](../web/frontend/app/messages.js) | Rich text, references, prompt cards, pending dock, receipts, rows and group-draft preview |
| [chat](../web/frontend/app/chat.js) · [work-state](../web/frontend/app/work-state.js) · [execution-drawer](../web/frontend/app/execution-drawer.js) · [composer](../web/frontend/app/composer.js) | Chat layout, activity, task selection and drawers, timers, swipes and composer |
| [room-details](../web/frontend/app/room-details.js) · [avatars](../web/frontend/app/avatars.js) | Detail views, avatar editing and change events |
| [viewport](../web/frontend/app/viewport.js) · [presence](../web/frontend/app/presence.js) | Viewport, startup, connectivity and persistence |

## Why Cybercab stylesheet order matters

Quote blocks take their structure from the [base layout](../web/frontend/group-chat.css) and their colors from the theme. The composer waiting indicator also responds to focus, dark mode, viewport width and reduced motion. Equal-specificity rules can change behavior when reordered. Start with the [page load order](../web/frontend/index.html) when tracing an override.

| Modules | Responsibility |
| --- | --- |
| [cybercab](../web/frontend/cybercab.css) | Light tokens, `html.dark` overrides, avatars and wordmark |
| [cybercab](../web/frontend/cybercab.css) | Sidebar and floating header |
| [messages](../web/frontend/cybercab/messages.css) | Timeline, quotes, receipts and cards |
| [composer](../web/frontend/cybercab/composer.css) · [activity](../web/frontend/cybercab/activity.css) · [work-panel](../web/frontend/cybercab/work-panel.css) | Composer, mentions, reply glow, work strip and drawer |
| [activity](../web/frontend/cybercab/activity.css) · [profile-webhooks](../web/frontend/cybercab/profile-webhooks.css) · [goals](../web/frontend/cybercab/goals.css) · [editor](../web/frontend/cybercab/editor.css) | Task steps and controls, with avatar cropping and webhook rules |
| [panels](../web/frontend/cybercab/panels.css) · [media](../web/frontend/cybercab/media.css) | Details, administration, model and usage pages, dialogs and desktop overrides |
| [folders](../web/frontend/cybercab/folders.css) | Pinned shelf, directory, compact menus and timestamps |
| [responsive](../web/frontend/cybercab/responsive.css) | Chat lane, collapsed sidebar, 820px breakpoint and model/usage overrides |
| [prompts](../web/frontend/cybercab/prompts.css) | Prompt cards and pending execution input |
| [group-draft](../web/frontend/cybercab/group-draft.css) | New-group draft |
| [settings](../web/frontend/cybercab/settings.css) | Settings shell, updates and embedded model pages |
| [canvas](../web/frontend/cybercab/canvas.css) · [inspector](../web/frontend/cybercab/inspector.css) | Canvas, nodes, inspector and local media queries |
| [inspector](../web/frontend/cybercab/inspector.css) · [pending-reply](../web/frontend/cybercab/pending-reply.css) | Message details, handoffs, drawer footer, prompt dock, badges and jump highlights |

## Why Android keeps state at screen scope

Compose can recompose a row at any time. The chat screen owns the list state and attachment picker, while the store holds drafts by room. The work panel and composer share task selection so changes reach both. Scroll decisions combine proximity to the bottom, sends and composer height to avoid pulling readers away from history.

| Modules | Responsibility |
| --- | --- |
| [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) · [ChatActivity](../android/app/src/main/java/org/lin0/relay/ChatActivity.kt) · [ChatWork](../android/app/src/main/java/org/lin0/relay/ChatWork.kt) | Imports, activity types and formatting |
| [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) · [ChatTimeline](../android/app/src/main/java/org/lin0/relay/ChatTimeline.kt) · [ChatDraft](../android/app/src/main/java/org/lin0/relay/ChatDraft.kt) · [ChatDock](../android/app/src/main/java/org/lin0/relay/ChatDock.kt) | Room projection, selected task, drafts, pending items, attachment pickers and scroll effects |
| [ChatTimeline](../android/app/src/main/java/org/lin0/relay/ChatTimeline.kt) · [ChatMessage](../android/app/src/main/java/org/lin0/relay/ChatMessage.kt) · [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) | Timeline `LazyColumn`, rows and header |
| [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) · [ChatDock](../android/app/src/main/java/org/lin0/relay/ChatDock.kt) | Bottom overlay, scroll-to-bottom button and measured composer height |
| [ChatActivity](../android/app/src/main/java/org/lin0/relay/ChatActivity.kt) · [ChatWorkDrawer](../android/app/src/main/java/org/lin0/relay/ChatWorkDrawer.kt) · [ChatWork](../android/app/src/main/java/org/lin0/relay/ChatWork.kt) | Task plan and execution drawers |
| [ChatActivity](../android/app/src/main/java/org/lin0/relay/ChatActivity.kt) · [ChatWork](../android/app/src/main/java/org/lin0/relay/ChatWork.kt) | Activity ticker, task pager and work strip |
| [ChatActivity](../android/app/src/main/java/org/lin0/relay/ChatActivity.kt) · [ChatDock](../android/app/src/main/java/org/lin0/relay/ChatDock.kt) · [ChatMedia](../android/app/src/main/java/org/lin0/relay/ChatMedia.kt) | Suspended work and prompt dock, attachments, draft tokens and read-only state |
| [ChatComposer](../android/app/src/main/java/org/lin0/relay/ChatComposer.kt) · [ChatDraft](../android/app/src/main/java/org/lin0/relay/ChatDraft.kt) | Inline message and task anchors, waiting glow, cancellation and send |
| [ChatScreen](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt) | Details, references and stop confirmation |
| [ChatDock](../android/app/src/main/java/org/lin0/relay/ChatDock.kt) · [ChatText](../android/app/src/main/java/org/lin0/relay/ChatText.kt) | Draft chips, paragraphs, links and code blocks |
| [ChatMessage](../android/app/src/main/java/org/lin0/relay/ChatMessage.kt) · [ChatMedia](../android/app/src/main/java/org/lin0/relay/ChatMedia.kt) | Message rows and attachments |
| [ChatPrompt](../android/app/src/main/java/org/lin0/relay/ChatPrompt.kt) | Message and execution prompt cards |
| [ChatComposer](../android/app/src/main/java/org/lin0/relay/ChatComposer.kt) | Waiting-border drawing |

## How iOS preserves view identity and attachment ownership

The SwiftUI timeline, work drawer and prompt dock share `ChatView` state. Extensions keep the same view identity for focus and scroll position. Photo import can outlast a room switch, so asynchronous work retains the original room identity and checks the connection before updating a draft.

| Modules | Responsibility |
| --- | --- |
| [ChatView](../ios/Summon/Views/ChatView.swift) · [ChatConversationData](../ios/Summon/Views/ChatConversationData.swift) · [ChatView+Activity](../ios/Summon/Views/ChatView+Activity.swift) · [ChatView+PromptDock](../ios/Summon/Views/ChatView+PromptDock.swift) · [ChatView+Timeline](../ios/Summon/Views/ChatView+Timeline.swift) | Screen environment and state, activity, pending-item and handoff projections |
| [ChatView+Timeline](../ios/Summon/Views/ChatView+Timeline.swift) | Row grouping, stable IDs, scrolling and jump targets |
| [ChatView](../ios/Summon/Views/ChatView.swift) | Page shell, toolbar, importer, sheets and room lifecycle |
| [ChatWorkProjection](../ios/Summon/Views/ChatWorkProjection.swift) · [ChatView+WorkDrawer](../ios/Summon/Views/ChatView+WorkDrawer.swift) | Task ordering, steps and plan drawer |
| [ChatView+Activity](../ios/Summon/Views/ChatView+Activity.swift) · [ChatWorkProjection](../ios/Summon/Views/ChatWorkProjection.swift) · [ChatView+WorkDrawer](../ios/Summon/Views/ChatView+WorkDrawer.swift) | Task summaries, paging and execution drawer |
| [ChatView+PromptDock](../ios/Summon/Views/ChatView+PromptDock.swift) | Pending prompt dock |
| [ChatView](../ios/Summon/Views/ChatView.swift) · [ChatComposerLayout](../ios/Summon/Views/ChatComposerLayout.swift) · [ChatMedia](../ios/Summon/Views/ChatMedia.swift) | Composer, both anchors, draft controls, send and file/photo staging |
| [SummonMotion](../ios/Summon/Components/SummonMotion.swift) · [ChatMessageRow](../ios/Summon/Views/ChatMessageRow.swift) | Button style, collapsible handoffs, message rows and context menu |
| [ChatMessageContent](../ios/Summon/Views/ChatMessageContent.swift) · [ChatMessageRow](../ios/Summon/Views/ChatMessageRow.swift) | Segments, main-actor cache, send progress and code blocks |
| [ChatMedia](../ios/Summon/Views/ChatMedia.swift) | Attachment preview and sharing |
| [ChatPromptCard](../ios/Summon/Views/ChatPromptCard.swift) | Message prompt card |
| [ChatView+PromptDock](../ios/Summon/Views/ChatView+PromptDock.swift) | Execution prompt card |
| [ChatView](../ios/Summon/Views/ChatView.swift) | Waiting glow and reduced motion |

[System architecture](ARCHITECTURE.md) · [Web](../web/README.en.md) · [Android](../android/README.en.md) · [iOS](../ios/README.en.md)
