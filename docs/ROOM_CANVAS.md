English | [简体中文](ROOM_CANVAS.zh-CN.md)

# Summon Bot room canvas and message layout design

**Implementation plan approved on 2026-12-22.** Reuse room workspaces, file APIs and message delivery. The design requires no additional SQLite tables, contract or projection layers, HTTP API routes, Bot tools or event buses.

## 1. Goals and views

Long analyses need more room than a chat bubble provides. Some tasks also benefit from a dedicated interface, such as a one-line request form, a side-by-side review, a dashboard or a specialist tool. Users must retain access to the composer, chat, stop controls and pending decisions even if the canvas fails. Switching views must preserve tasks, memory, workspaces and files.

Rooms have two views.

- **Chat** opens by default. It keeps the [pending decisions](../web/frontend/app/execution-prompts.js), [progress and stop controls](../web/frontend/app/work-band.js) and [room details](../web/frontend/app/room-details.js).
- **Canvas** becomes available in the header when the room workspace contains canvas files. A menu selects among multiple canvases. A built-in workbench template provides a starting point. In collaboration rooms, a Bot may suggest a custom panel alongside its answer when interaction would help with media review, asset selection, prototyping, dashboards or parameter tuning. It should wait for consent or a direct request before building the panel.

Web, Tauri and Lite use sandboxed single-file HTML. The mobile phase calls for six native block types. The built-in Summon hub stays in chat. Archiving a room unloads the canvas and leaves its chat history available for reading.

## 2. Reading messages

- Keep ordinary replies and acknowledgments in bubbles. A Bot can request a wide, borderless layout with `presentation: "article"` in `send`. Markdown headings and tables can also select this layout. Use structure and explicit fields to choose the layout, independent of language or message length. Give paragraphs breathing room, limit bold emphasis and place quoted text above the body.
- A correction identifies the earlier message by ID or `#seq` in `supersedes`. Its optional `correction_note` summarizes the change. Show a notice and a link to the new message above the original. Keep the original readable without replacing text based on offsets or reading time.
- The [Bot writing instructions](../bot/src/agent/system-prompt.mjs) call for leading with the outcome and its impact, comparing options in tables and labeling estimates, measurements and targets. Keep decision evidence and limitations in `text`. Put logs, commands and implementation details in collapsible `details`.

## 3. Storage

Each room owns [a default workspace](../capabilities/platform/project-workspaces.mjs#L7) named `ws-room-<roomId>`, exposed as `$SUMMON_ROOM_WORKSPACE`. Keep canvas files there, outside user repositories in `attached_workspaces`.

```text
$SUMMON_ROOM_WORKSPACE/canvas/
  index.html     Desktop canvas. Additional pages use <name>.html.
  mobile.json    Optional native mobile layout.
  data/          Persistent annotations, parameters and other canvas data.
  .history/      Snapshots taken before overwrite, e.g. index.20261222-1540.html.
```

Use the [authenticated file routes](../capabilities/gateway/file-routes.mjs#L48-L78) across local, Tauri, Lite and Relay nodes. Directory listing uses `GET /api/workspaces/:id?directory=...`, reads use `GET /api/workspaces/:id/file?path=...` and writes use `POST /api/files`. Keep the existing path and plaintext secret checks. Summon, Codex, AGY and pi can use `read`, `save_file` or regular file editing.

Store the preferred home view per node and room in local storage on desktop and in UserDefaults or DataStore on mobile. Open an available canvas directly when the user selects it as home. Leave `room_presentation` unchanged. The mobile phase also removes the dependency between `isCompanion` and task visibility in [ChatView.swift](../ios/Summon/Views/ChatView.swift#L93-L94) and [ChatScreen.kt](../android/app/src/main/java/org/lin0/relay/ChatScreen.kt).

## 4. Desktop host and SDK

Produce a self-contained HTML file. A Bot can write a simple page directly. Engines can bundle React, Canvas, WebGL or Spine with esbuild or vite-plugin-singlefile. Load large images, videos, atlases and data files on demand.

The host fetches `canvas/index.html` through the authenticated workspace API, injects the SDK and loads the result into an iframe with `sandbox="allow-scripts"` and `referrerpolicy="no-referrer"`. Web uses `srcdoc`. Lite loads a bootstrap frame. The frame must have no same-origin privileges or direct access to the parent DOM, cookies, gateway token or Tauri IPC. The content security policy is

```text
default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline' blob:; img-src data: blob:; media-src blob:; font-src data: blob:; connect-src 'none'; form-action 'none'
```

Hide the mounted frame with `display: none` when switching to chat in the same room to preserve WebGL, media and zoom state. Dispose of it on a room or node change, crash or explicit reload.

The frozen `window.SummonCanvas` object communicates over a dedicated `MessageChannel` scoped to the mounted room.

| Method | Behavior |
| --- | --- |
| `getRoomState()` | Read the current room, members, tasks, work state, pending prompts, recent messages, files, workspaces and theme. |
| `listFiles(ws, dir?)`, `readFile(ws, path)` | List or read room and attached workspace files. The host can also read room attachments. Transfer bytes as an ArrayBuffer and expose a Blob for object URLs so the frame needs no credentials. |
| `readData(name)`, `writeData(name, json)` | Access only approved filenames in `canvas/data/`. Use the existing file API and secret checks. The frame cannot overwrite HTML or attached workspaces through this interface. |
| `sendToBot({ text, targetBot?, quiet? })` | Ask the host to confirm a directed request through `POST /api/rooms/:id/messages`. Default to the task owner or room lead. Keep approvals and stop controls in the host. |
| `onRoomChange(listener)` | Subscribe to room changes from the existing event stream and theme updates. Check for updated canvas files and offer a refresh when needed. |

## 5. Host controls and recovery

[Chat](../web/frontend/app/chat.js) mounts the header, pending decisions, progress controls and composer independently. Only the central message area switches views.

**Edit page** temporarily repurposes the composer. The user can exit this mode. Send the page path and selection context to the room lead with `directed: true`, `quiet: true` and `mentions: [summonBotId]`. The lead can edit simple pages directly and delegate heavier work.

The optional `directed` and `quiet` fields apply to both `send` and the room messages API. For directed messages with mentions, [room wakeups](../capabilities/platform/wakeup-rules.mjs) reach only the mentioned Bots, including in rooms with all-message subscriptions. Collapse quiet operations into a compact record. [Duplicate reply handling](../capabilities/platform/tool-messages.mjs) exempts messages carrying presentation, correction or directed delivery instructions.

1. On a failed or empty load, an eight-second ready timeout or an uncaught error, dispose of the iframe and channel. Return to chat and offer retry, rollback and editing controls. Leave running tasks alone.
2. Write a local mounting marker before loading. Change it to `ready` on handshake and clear it on normal departure. If the next visit finds an unfinished mount, open chat. Keep an open-in-chat action in the room menu.
3. Before replacing the HTML, archive it under `canvas/.history/`. Rollback restores the latest snapshot and reloads the page without modifying user data.

## 6. Planned mobile layout

After desktop sign-off, SwiftUI and Compose will read `canvas/mobile.json` through the workspace file API. Support one level of `tabs` and six native blocks. Mobile clients will neither execute desktop HTML nor interpret custom scripts.

```json
{
  "title": "Reward dialog review",
  "blocks": [
    { "type": "markdown", "title": "Decision", "text": "Change the sample text only. Keep the reward rules." },
    { "type": "compare", "left": { "ws": "room", "path": "artifacts/v3.png", "label": "Original V3" },
                         "right": { "ws": "room", "path": "artifacts/v5.png", "label": "Preview V5" } },
    { "type": "annotations", "data": "annotations.json" },
    { "type": "actions", "items": [{ "label": "Revise", "prompt": "Revise using canvas/data/annotations.json.", "targetBot": "auto" }] }
  ]
}
```

| Block | Native behavior |
| --- | --- |
| `markdown` | Render headings, text, lists and links from inline text or a workspace Markdown file. |
| `table` | Show structured comparisons with horizontal scrolling or cards on narrow screens. |
| `media` | Preview images, galleries and attachments by workspace path or room file ID. |
| `compare` | Slide or toggle between two versions. |
| `annotations` | Read and append notes in a JSON data file using the file API. |
| `actions` | Send directed requests from labeled buttons with optional text input, or invoke existing stop and decision controls. |

Skip unsupported blocks or return to chat if the layout is missing or invalid. Preserve files, pending decisions and task progress.

## 7. Delivery plan

Follow the [development conventions](../AGENTS.en.md).

1. **Backend and desktop.** Update [send fields](../capabilities/platform/contract-rooms.mjs), [message projection](../capabilities/chatroom/message-data.mjs), [writing](../capabilities/chatroom/message-send.mjs) and delivery. Implement article layout and correction links in [messages](../web/frontend/app/messages.js), design mode in the [composer](../web/frontend/app/composer.js) and register [frontend assets](../web/backend/frontend-assets.mjs). Ship the [host](../web/frontend/app/room-canvas/sandbox-host.js), [catalog](../web/frontend/app/room-canvas/catalog.js), [shared state](../web/frontend/app/room-canvas/canvas-state.js), [file access](../web/frontend/app/room-canvas/canvas-files.js), [frame lifecycle](../web/frontend/app/room-canvas/canvas-mount.js), [RPC handlers](../web/frontend/app/room-canvas/canvas-rpc.js), [SDK](../web/frontend/app/room-canvas/sdk.js), [workbench template](../web/frontend/app/room-canvas/workbench-template.js) and styles. Use the desktop development flow to check reading, panel generation, saved annotations, directed revisions, retained view state, remote images and failure recovery in a real room.
2. **Native mobile.** After desktop sign-off, synchronize article layout and corrections in [ChatMessageContent.swift](../ios/Summon/Views/ChatMessageContent.swift) and [ChatMessage.kt](../android/app/src/main/java/org/lin0/relay/ChatMessage.kt), update task visibility and implement the six blocks. Increment the version and release through GitHub Actions.
