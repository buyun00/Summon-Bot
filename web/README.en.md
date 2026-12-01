English | [简体中文](README.md)

# Summon Bot Web

The web service handles the user-facing HTTP entry point, serves the browser app and distributes client releases. `startWeb({ gatewayUrl, gatewayToken, ... })` forwards supported `/api/` requests to the capabilities service. Pi, Bot creation and the application databases belong to the runtime.

Stopping the web service leaves the capabilities service and Bots running. The public entry point excludes internal `/tools`, `/mcp` and administration endpoints. Writes require a same-origin request. Uploads and ordinary JSON requests have separate size limits. SSE responses and artifact downloads are streamed.

`/api/releases` lists published clients. Platform routes under the same prefix supply version metadata and package downloads. Publishing requires a separate private credential. Clients only query and download. The legacy `/sw.js` unregisters the old offline component and does not register a PWA. [Client releases and updates](../docs/CLIENT_RELEASES.md)
