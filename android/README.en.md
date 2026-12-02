English | [简体中文](README.md)

# Summon Bot for Android

The native Compose client signs in through the Relay Hub and connects to paired online host nodes using protocol 3 (default Hub URL comes from root `release.json`).

Group chats support mentions, replies, attachments, material references and pins. The client also exposes Bot settings, base attention rules, subscriptions and reminders. For work sessions and internal conversations, the service supplies the targets available for input, output, stopping and resuming. Settings cover model connections, execution directories and host quotas. The client keeps local drafts, attachments and unconfirmed sends during upgrades. Before retrying a send, it checks the original `clientId`.

GitHub Actions builds the production APK from pushed code and publishes it to GitHub Releases with the existing signing identity. To build and publish manually from the repository root, run

```sh
npm run release:android -- --publish
```

The version comes from the root `release.json`. Signing credentials live in the production host's private configuration and in GitHub Actions Secrets. Update checks and downloads look for an artifact on the device first, then go directly to GitHub Releases. The app checks for updates in the foreground. From Settings, the user can download the APK and confirm installation in Android. [Client releases and updates](../docs/CLIENT_RELEASES.md)

The access token stays in encrypted storage. The client permits plain HTTP for `localhost`, single-label hostnames and `.local` names, matching the iOS local-network exception.

**Token statistics** in the workspace menu includes date filters, rankings by Bot, direct chat and room, breakdowns by source, model and day, individual calls, and a comparison with provider usage screenshots. Screenshot totals appear separately from locally recorded calls. Missing usage is neither attributed to individual Bots nor used to estimate the full day's cache hit rate.
