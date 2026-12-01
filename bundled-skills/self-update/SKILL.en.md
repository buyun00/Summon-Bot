---
name: self-update
description: Check, download and install local Summon Bot updates on Windows and macOS through manage_update
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Updating the local installation

Use `manage_update` to inspect the version, predownload a package or schedule unattended installation. The updater detaches from the process tree, drains the active turn, installs silently and restarts. After restart the system reports the outcome back to the room.

| Call | Effect |
| --- | --- |
| `manage_update({ action: "status" })` | Current version and build, downloaded package and last self-update receipt. |
| `manage_update({ action: "check", expected_commit? })` | Latest local and GitHub release. After pushing a commit, use its prefix as `expected_commit` to see whether its package is available. |
| `manage_update({ action: "download", expected_commit?, source? })` | Downloads the platform package in the background and checks its size while the conversation continues. |
| `manage_update({ action: "install", expected_commit?, source?, room?, force? })` | Downloads if necessary, launches a detached updater and immediately returns `{ scheduled: true }`. Tell the user briefly that the host is about to restart (typically 20–30 seconds), then end the turn so the runtime can drain. |

## Authorization

When the user explicitly asks in the room for the machine to update, including “install a new version when available” or “update yourself after packaging,” install once the check and download are ready. If they only ask for a version check or a new release is discovered independently, use `send` with `prompt: { kind: "permission", ... }`. Explain the version change and brief restart, then install after approval.

## Updating after development in Summon

1. After changing and checking the code, run `npm run release:version`, commit and push to `main` for GitHub Actions to build the packages.
2. Check readiness with `manage_update({ action: "check", expected_commit: "<sha>" })`. A `set_wakeup` reminder can take the place of continuous polling.
3. When the matching package is ready and installation is authorized, call `manage_update({ action: "install", expected_commit: "<sha>" })`. Announce the restart and end the turn. The system posts the result to this room after recovery.
