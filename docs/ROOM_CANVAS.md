English | [简体中文](ROOM_CANVAS.zh-CN.md)

# Room canvases for collaborative review

By the tenth image in a twelve-image review, it is hard to remember which version of the third one you picked. A canvas keeps candidates, ordering and annotations in one place. Chat retains the brief, discussion and decisions. The page can serve another batch while saved choices stay in the room workspace.

## Open a canvas from chat

In a regular collaboration room, ask a Bot to “Make a side-by-side review page for these images, keep my shortlist and ask before assigning revisions.” A Bot can also suggest a panel for repeated filtering, comparisons or parameter tuning and ask before building it. On Web and desktop, open the canvas from the room header, choose a page or make it the default on this device. The host keeps a route back to chat even if the page fails to load.

## Why chat stays beside the canvas

Reviewers often need the original brief alongside the work. The split layout places the canvas on the left and chat on the right. Widen the chat pane to read a long comment or collapse it to inspect the full image. The client owns the conversation so a replacement page can reuse messages, replies and pending actions.

On narrower windows, opening chat automatically collapses the room list. Opening room details temporarily hides chat. When chat is collapsed, the buttons at the bottom right show unread or pending items and let you reopen chat or edit the page. The client remembers the [collapsed state](../web/frontend/app/room-canvas/split-pane.js) separately for each node and room.

## Why pages and data live separately

| Location in the default room workspace | Purpose |
| --- | --- |
| `canvas/index.html` and `canvas/<name>.html` | Each page is self-contained HTML. Inline scripts and styles and load assets on demand so individual pages can be regenerated. |
| `canvas/data/` | Store annotations, parameters and choices independently. Pages share the directory, so choose filenames by purpose. |
| `canvas/.history/` | The platform file interface archives pages on overwrite. Engines writing directly to disk must preserve the previous page themselves. |

Keeping review tools in the room workspace keeps them out of attached source trees. Annotations retain their own versions when HTML is restored. Each client stores its own home-page preference.

## How a page talks to the host

The host loads a restricted iframe and injects `window.SummonCanvas`. Scripts can run under a content security policy that restricts external requests. Use the following interfaces for room data without embedding credentials or constructing API URLs.

| Interface | Behavior |
| --- | --- |
| `getRoomState()` | Read a room snapshot. Retrieve file contents on demand. |
| `listFiles(ws, dir, opts)` | Browse an allowed workspace. Use `room` for the default workspace and a cursor or `{ all: true }` for pagination. |
| `readFile(ws, path)` | Return bytes, a Blob and metadata. Also accepts a room file or attachment target object. |
| `readData(name)` | Read a data file, parse JSON automatically and return `null` for a missing file. |
| `writeData(name, data, opts)` | Write a single data file using the last read revision or an explicit `revision`. Reread and merge on conflict. |
| `sendToBot({ text, targetBot })` | Request a send from a user click. The host displays confirmation. |
| `onRoomChange(listener)` | Listen for room events and return an unsubscribe function. |

For example, save the selection when a user checks an image. Reading first lets the host include the known file revision.

```js
async function selectImage(imageId) {
  const api = window.SummonCanvas
  const review = await api.readData('review.json') ?? {}
  return api.writeData('review.json', { ...review, [imageId]: true })
}
```

## Why sending needs confirmation

A shortlist expresses a preference. Assigning revisions can incur costs or overwrite a deliverable. The active canvas requests a send to a member of the room. Automatic targeting first considers the owner of a single active or waiting task, then the canvas lead. The host lets the user confirm, edit in the composer or cancel. If no owner is available, mention a member in chat.

[Discovery and recovery](../web/frontend/app/room-canvas/catalog.js) · [Sandbox](../web/frontend/app/room-canvas/canvas-mount.js) · [SDK](../web/frontend/app/room-canvas/sdk.js) · [Data and targeting](../web/frontend/app/room-canvas/canvas-rpc.js) · [Host actions](../web/frontend/app/room-canvas/sandbox-host.js)
