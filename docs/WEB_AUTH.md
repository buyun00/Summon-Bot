[English](WEB_AUTH.md) | [简体中文](WEB_AUTH.zh-CN.md)

# Web & App Access Authentication

`web/backend/auth.mjs` authenticates the host's business APIs, SSE streams, attachment downloads and static assets, including on localhost. Before instance-session authentication, the Web server handles origin-checked local release feeds (`/api/releases`), instance probes (`/auth/instance`), keyed inbound webhooks (`/api/webhooks/*/ingest`, `/h/*`), and published game bundle files with their own scoped tickets. [Host routing](../web/backend/server.mjs#L149-L173)

## 1. Access Token (`web.accessToken`)

- Production deployments store an independent 32-byte random token (base64url encoded, at least 43 characters) under `web.accessToken` in the formal data root's `config/deployment.json`.
- This token is separate from internal gateway/control credentials and is never committed to source control.
- Fresh deployments generate it automatically; Web refuses to start if the token is missing or shorter than 43 characters.

## 2. Client Authentication Flows

- **Native iOS & Android**: Users sign in to the Relay Hub with username and password (or register with an invite code). The Hub issues a session token stored in iOS Keychain / Android encrypted storage, sent as `Authorization: Bearer <hubSessionToken>` to select an online paired host node. Direct host API clients can also authenticate directly with `Authorization: Bearer <web.accessToken>`.
- **Browser through Relay Hub.** Sign in to the Hub and select a paired online host. The Hub routes requests to that node.
- **Installed Tauri desktop.** At startup, the app reads `web.accessToken` from its local deployment, requests a session at `POST /auth/session` and sets the returned cookie in the WebView before opening the workspace.
- **Browser connecting directly to the host**
  - Unauthenticated requests to `/` or pages receive a minimal `401` login shell containing zero application data, hardened with a per-request CSP script/style nonce, `Referrer-Policy: no-referrer`, and `frame-ancestors 'none'`.
  - Submitting the token calls `POST /auth/session` via the `Authorization: Bearer` header (never placed in URLs or `localStorage`). On success, the server sets an HMAC-SHA256 signed session cookie:
    - Public HTTPS uses `__Host-summon_session` with `Secure`;
    - Local HTTP uses port-scoped `summon_local_session` (or `summon_local_session_<port>` for non-8787 ports).
  - Cookies carry `HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000` (30-day lifetime) and renew daily on active use. Sessions survive page reloads, browser restarts, and server restarts.
  - Because signatures bind to `web.accessToken`, rotating the token in `config/deployment.json` and restarting Web immediately revokes both the old token and all existing browser sessions. On any API `401`, the Web client returns to the login view.

## 3. Rate Limiting & Local Release Fallback

- Missing or invalid credentials are throttled by raw TCP socket address (`req.socket.remoteAddress`, ignoring spoofable forwarded IP headers): up to **20 failures/minute** per source and **200 failures/minute** globally (tracking table capped at 4,096 sources), returning `429` with `Retry-After: 60`.
- Visitors behind a reverse tunnel may share the same local socket bucket, but valid tokens and valid signed session cookies bypass failure limits so attackers cannot lock out legitimate users.
- Signed sessions are stateless and consume no server-side session table memory. This throttling guards authentication attempts and does not replace edge network protection.
- Origin-checked loopback requests can read public local releases without an instance session. For remote requests, `/api/releases` requires an instance session or valid host token and returns the GitHub catalog with direct download links. The `?local=1` query is available only on localhost.
