[English](CLIENT_RELEASES.md) | [简体中文](CLIENT_RELEASES.zh-CN.md)

# Client Releases & Auto-Update

Summon Bot ships four first-party clients: standard Web, Windows / macOS (Apple Silicon) Tauri Desktop, native Kotlin / Compose Android, and native SwiftUI iOS 26. Web and Tauri Desktop share the same production Web UI.

Once Web changes are finalized, synced to native clients, committed, and pushed:
- **Windows**: Packaged locally on Windows and published only to the local release directory (never uploaded from the local machine to GitHub).
- **GitHub Releases (Windows / macOS / Android)**: Built and published exclusively by GitHub Actions from the same commit.
- **iOS** ships through TestFlight. The default internal group is `Personal`, and `Alpha Test` is the optional external group. [iOS release and APNs guide](IOS_TESTFLIGHT.md)

## 1. Download & Update Source Order

Windows x64 ships a Tauri NSIS EXE installer, Apple Silicon macOS ships a signed/notarized Tauri `arm64` DMG, and Android ships a universal APK. Native iOS and Android sign in with a Relay Hub account on first launch and select an online paired host node.

Windows, macOS and Android compare the available builds by `buildNumber`, then by version. The device's local package wins a tie. Remote installers download directly from [GitHub Releases](https://github.com/buyun00/Summon-Bot/releases). Locally, `http://127.0.0.1:8787` serves `<SUMMON_DATA_ROOT>/client-releases/<platform>/<arch>`.

- **Tauri desktop** requests the local and GitHub manifests in parallel. The local request has a 1.2-second timeout. If the selected local download fails, Tauri can retry the GitHub package when it too is newer than the installed version.
- **Android** checks localhost first, then GitHub, even when it finds a local APK. If the selected local download fails, it can retry with a newer-than-installed APK from GitHub.
- **Web** checks localhost and merges the result with the release catalog. If the browser blocks localhost, the panel can still list GitHub packages. Each download button links to the chosen file. If that link fails, refresh the catalog before trying again.
- **iOS** checks GitHub Latest Release and installs/updates through TestFlight. The `testflightUrl` in root `release.json` supplies the link in **Settings → Updates**, in-app TestFlight redirects, and the GitHub Release table. For public testing, use Apple's `https://testflight.apple.com/join/<code>` link.

A signed-in remote request to `GET /api/releases` returns the GitHub catalog and direct links. A local request compares the local and GitHub entries for each target. On localhost `?local=1` reads only local releases, and `?refresh=1` refreshes the GitHub catalog when requested.

Windows, macOS, and Android share the [latest GitHub release](https://github.com/buyun00/Summon-Bot/releases/latest). The page lists direct EXE, DMG, and APK downloads by platform with one set of release notes.

Tauri and Android read the `latest-<platform>-<arch>.json` manifest for their target from the latest GitHub release. They download the installer from the version-specific link in that manifest. The local API serves `latest.json` in each platform directory.

## 2. Versioning & Local Windows Release

Root `release.json` supplies the release `version`, monotonic `buildNumber` and `githubRepository` for packaging and distribution. The default Relay Hub URL is injected from `SUMMON_HUB_URL` (via `.env` or GitHub Actions variables), or entered directly in the client sign-in screen when unset. Bump the version before each release.

```powershell
npm run release:version
```

This synchronizes workspace `package.json`, lockfiles, and the Xcode project version (Android reads `release.json` directly). After the push, GitHub Actions builds the public release. A Summon development room hands off at that point and the user installs the update from the independent client. An external developer who also needs to update the existing runtime and produce a local Windows package can run the following command from the repository root.

```powershell
npm run release:all
```

This builds the local Windows package plus the formal Web and backend from the current Git commit:
- **Same-protocol releases**: Update Web/backend immediately while clients roll out via their respective channels.
- **Protocol change.** Make the same commit's client builds available on GitHub Releases and TestFlight before switching the production runtime. On Windows, `release:all` stages the local Windows package first. If the installer cannot confirm client availability, the standard command can warn and continue, so schedule the switch after the remote builds are ready.
- For initial Tauri desktop dependency installation, run `npm ci --prefix desktop-tauri --no-audit --no-fund`.

You can also invoke individual release commands:

```powershell
npm run release:desktop:tauri
npm run release:web -- --committed-only
```

- Use `npm run release:web` during external Web development when the workspace changes are compatible with the deployed client protocol. It installs those changes at the single production Web entry point.
- On Windows, `release:desktop:tauri` publishes only to the local release directory by default (`--publish` is also local-only; `--github` is reserved for GitHub Actions).

## 3. GitHub Actions Workflows

The [client releases workflow](../.github/workflows/client-releases.yml) runs when `release.json` changes on `main`. For manual runs, select `cloud` for all platforms or choose `windows-tauri`, `windows-lite`, `macos-tauri`, `macos-lite` or `android` individually. Selecting `candidate` uploads packages only to the current Actions run's artifacts. Only manual `cloud` runs with `candidate` selected also build and upload an unsigned iOS simulator app in the `macos-tauri` job. The workflow builds clients without running a test suite or starting a preview server.

Production builds upload their installers and platform manifests to one `client-v<version>` draft. Once all five installers from the same commit are ready, the workflow marks the release as Latest. Starting with 0.8.5, each published version keeps its release page, installers and update manifests at their original version-specific URLs. A single-platform run can fill in a missing package in the same draft.

- **Windows (x64 Tauri)** builds an EXE on a GitHub Windows runner with Rust and Tauri NSIS.
- **macOS (Apple Silicon `arm64` Tauri)** builds an `arm64` DMG on a GitHub Mac runner, signs it with Developer ID Application and Hardened Runtime, submits it for Apple notarization, and staples the ticket. [macOS Signing & Notarization](MACOS_SIGNING.md)
- **Android**: Built on a Linux runner with Java 17 and the repository Gradle wrapper using the existing signing identity supplied via GitHub Actions Secrets (original keystore stays only in host private config):
  - `SUMMON_ANDROID_KEYSTORE_BASE64`
  - `SUMMON_ANDROID_KEY_ALIAS`
  - `SUMMON_ANDROID_STORE_PASSWORD`
  - `SUMMON_ANDROID_KEY_PASSWORD`
- **iOS.** When `SUMMON_IOS_RELEASE_ENABLED` is `true`, changes to `release.json` on `main` or a manual release trigger signing, archiving and upload. The [internal workflow](../.github/workflows/ios-testflight.yml) distributes every version to `Personal`. When enabled, the [external workflow](../.github/workflows/ios-testflight-external.yml) submits only the latest available internal build for `Alpha Test` at 21:17 Beijing time and skips days with an existing submission.

## 4. Per-Platform Update Experience

- **Windows Tauri Desktop**: Installs per-user via NSIS EXE. Automatically checks for updates on startup and periodically and downloads in the background; once ready, an indicator dot appears on the bottom-left avatar and clicking **Install Update** in the avatar popup menu stops any self-managed local runtime, silently installs, and restarts automatically.
- **macOS Tauri Desktop**: Automatically checks and downloads the notarized `arm64` DMG in the background; clicking **Install Update** in the avatar popup menu stops any self-managed local runtime, silently mounts the DMG, replaces the installed `.app` with the copy from the DMG, and relaunches (falling back to opening the downloaded DMG if the install directory is read-only).
- **Android**: Checks for updates on foreground resume and automatically downloads newer APKs in the background; displays a prominent top-left update pill next to the avatar (showing download progress or ready state) so tapping triggers downloading or hands installation directly to the Android package installer, with matching entries in the avatar menu and Settings.
- **iOS**: Checks GitHub Latest Release on launch and foreground resume; displays a prominent top-left update pill next to the avatar when a newer release is available so tapping jumps straight to TestFlight, with matching manual check and TestFlight update actions in the avatar menu and Settings (**Client Updates**). [iOS release guide](IOS_TESTFLIGHT.md)

## 5. Production Boundaries

- The installed Tauri desktop client hosts the runtime at `%LOCALAPPDATA%/Summon Bot/summon-runtime` and stores business data under `%APPDATA%\Relay\data` on Windows or `~/Library/Application Support/Relay/data` on macOS (overridable via `SUMMON_DATA_ROOT` in `.env`). Source `dist/` is strictly a backend build staging area; `<SUMMON_DATA_ROOT>/client-releases` is never wiped by backend cleanup and keeps only the current artifact per target.
