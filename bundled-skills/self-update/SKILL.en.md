---
name: self-update
description: Check, download and install local Summon Bot updates with manage_update on Windows x64 and macOS arm64
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Updating the local installation

Use `manage_update` to manage the local installation.

- `manage_update({action:"status"})` returns the current version and build, the downloaded package and the last update receipt.
- `manage_update({action:"check",expected_commit:"<sha>"})` checks the local release directory and GitHub Releases. Omit `expected_commit` to check the latest version. With a commit prefix, `commitMatched` means the candidate package matches and `alreadyRunningCommit` means the host already runs that commit.
- `manage_update({action:"download",expected_commit:"<sha>"})` waits for the download result before returning. Predownloads accept an optional `source` and commit prefix.
- `manage_update({action:"install",expected_commit:"<sha>"})` downloads if necessary and attempts to schedule a detached updater. It accepts `source`, `room` and `force`. Only on `scheduled:true` announce the restart and end the turn so the updater can drain, install and restart. After recovery, the result goes to the specified `room`, or to the current room if omitted. For `scheduled:false`, explain the returned `status`.

## Installation authorization

If the user explicitly requests a local update, including “install when a new version is available” or “update after packaging,” install once the package is ready. If the user only asks for the version or the Bot discovers a release itself, use a `send` card of kind `permission` to explain the version change and brief restart. Install after approval.

## Updating after development in Summon

After changing and checking the code, run `npm run release:version`, commit and push to `main` so GitHub Actions builds the packages. Use `check` with the target commit prefix to check progress. Use `set_wakeup` for a later check if needed. If the host already runs the target commit, tell the user. Otherwise, wait until both `commitMatched` and `updateAvailable` are true and follow the installation authorization and receipt above.
