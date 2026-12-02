[English](CLIENT_RELEASES.md) | [简体中文](CLIENT_RELEASES.zh-CN.md)

# Client Releases & Auto-Update

Summon Bot ships four first-party clients: standard Web, Windows / macOS (Apple Silicon) Tauri Desktop, native Kotlin / Compose Android, and native SwiftUI iOS 26. Web and Tauri Desktop share the same production Web UI.

Once Web changes are finalized, synced to native clients, committed, and pushed:
- **Windows**: Packaged locally on Windows and published only to the local release directory (never uploaded from the local machine to GitHub).
- **GitHub Releases (Windows / macOS / Android)**: Built and published exclusively by GitHub Actions from the same commit.
- **iOS**: Signed, archived, uploaded, and distributed to TestFlight internal (`Personal`) and external (`Alpha Test`) groups by GitHub Actions; see [iOS Auto-Packaging, TestFlight & APNs Guide](IOS_TESTFLIGHT.md).

## 1. Download & Update Source Order

Windows x64 ships a Tauri NSIS EXE installer, Apple Silicon macOS ships a signed/notarized Tauri `arm64` DMG, and Android ships a universal APK. Native iOS and Android sign in with a Relay Hub account on first launch and select an online paired host node.

Every client selects the newest available release across local and remote feeds:

1. **Compare local vs. GitHub, pick the newer build**: Queries both localhost `http://127.0.0.1:8787` (`D:/Relay-Bot-data/client-releases/<platform>/<arch>`) and the public [buyun00/Summon-Bot Releases](https://github.com/buyun00/Summon-Bot/releases), comparing `buildNumber` and semantic version. When the local artifact is at least as new as GitHub, it downloads from localhost; when localhost is stale, missing, unavailable, or a local download fails, it falls back directly to GitHub Releases—never proxied through the formal host and never reading the source tree.
2. **iOS TestFlight jump link**: Setting `testflightUrl` in root `release.json` (recommended: Apple's official external testing Public Link `https://testflight.apple.com/join/<code>`) automatically adds a direct join button to both the in-app **Settings → Updates** iOS row and the GitHub Release table.

The Web "Client Downloads & Updates" panel uses the same lookup rule. Remote `GET /api/releases` returns only the GitHub catalog and direct links; the local endpoint compares local artifacts against GitHub and returns the newer build (`?local=1` checks localhost only without contacting GitHub; `?refresh=1` bypasses the short GitHub cache). When browser policies block localhost access, it falls back seamlessly to GitHub.

Windows, macOS, and Android share the [latest GitHub release](https://github.com/buyun00/Summon-Bot/releases/latest). The page lists direct EXE, DMG, and APK downloads by platform with one set of release notes.

Each client reads its `latest-<platform>-<arch>.json` manifest from the latest release and downloads the installer from the version-specific link in that manifest. The local API serves `latest.json` in each platform directory.

## 2. Versioning & Local Windows Release

All platforms read `version`, monotonic `buildNumber`, `appUrl`, and `githubRepository` from root `release.json`. Bump the version before each release:

```powershell
npm run release:version
```

This synchronizes workspace `package.json`, lockfiles, and the Xcode project version (Android reads `release.json` directly). After the push, GitHub Actions builds the public release. A Summon development room hands off at that point and the user installs the update from the independent client. An external developer who also needs to update the existing runtime and produce a local Windows package can run the following command from the repository root.

```powershell
npm run release:all
```

This builds the local Windows package plus the formal Web and backend from the current Git commit:
- **Same-protocol releases**: Update Web/backend immediately while clients roll out via their respective channels.
- **Protocol-changing releases**: Stage the local Windows package first, then verify that same-commit GitHub Releases and TestFlight builds are actually available before switching the formal server (querying App Store Connect directly when configured, or reading the same-commit Actions result).
- For initial Tauri desktop dependency installation, run `npm ci --prefix desktop-tauri --no-audit --no-fund`.

You can also invoke individual release commands:

```powershell
npm run release:desktop:tauri
npm run release:web -- --committed-only
```

- During active Web crafting, `npm run release:web` installs a protocol-compatible workspace build to the single formal Web entry so changes can be inspected live.
- On Windows, `release:desktop:tauri` publishes only to the local release directory by default (`--publish` is also local-only; `--github` is reserved for GitHub Actions).

## 3. GitHub Actions Workflows

The [Client releases workflow](../.github/workflows/client-releases.yml) triggers automatically on `main` when `release.json` changes, or manually for `cloud`, `windows-tauri`, `macos-tauri`, or `android`. It installs dependencies, builds, and publishes without running tests or spawning preview servers.

Production builds upload their installers and platform manifests to one `client-v<version>` draft. Once all three installers from the same commit are ready, the workflow marks the release as Latest. Starting with 0.8.5, each published version keeps its release page, installers and update manifests at their original version-specific URLs. A single-platform run can fill in a missing package in the same draft.

- **Windows (x64 Tauri)** builds an EXE on a GitHub Windows runner with Rust and Tauri NSIS.
- **macOS (Apple Silicon `arm64` Tauri)** builds an `arm64` DMG on a GitHub Mac runner, signs it with Developer ID Application and Hardened Runtime, submits it for Apple notarization, and staples the ticket. [macOS Signing & Notarization](MACOS_SIGNING.md)
- **Android**: Built on a Linux runner with Java 17 and the repository Gradle wrapper using the existing signing identity supplied via GitHub Actions Secrets (original keystore stays only in host private config):
  - `SUMMON_ANDROID_KEYSTORE_BASE64`
  - `SUMMON_ANDROID_KEY_ALIAS`
  - `SUMMON_ANDROID_STORE_PASSWORD`
  - `SUMMON_ANDROID_KEY_PASSWORD`
- **iOS**: Signed, archived, and uploaded to TestFlight via [ios-testflight.yml](../.github/workflows/ios-testflight.yml) on `release.json` changes or manual dispatch.

## 4. Per-Platform Update Experience

- **Windows Tauri Desktop**: Installs per-user via NSIS EXE. Automatically checks for updates on startup and periodically (1.2 s local probe before falling back to GitHub Releases) and downloads in the background; once ready, an indicator dot appears on the bottom-left avatar and clicking **Install Update** in the avatar popup menu stops any self-managed local runtime, silently installs, and restarts automatically.
- **macOS Tauri Desktop**: Automatically checks and downloads the notarized `arm64` DMG in the background; clicking **Install Update** in the avatar popup menu stops any self-managed local runtime, silently mounts the DMG, atomically replaces the `.app`, and relaunches (falling back to opening the downloaded DMG if the install directory is read-only).
- **Android**: Checks for updates on foreground resume, automatically downloads newer APKs in the background, shows an indicator dot on the avatar with an **Install Update** entry in the avatar menu, and hands installation to the Android package installer.
- **iOS**: Installed and updated through TestFlight (`Personal` internal group or public `Alpha Test` external group); see [iOS Auto-Packaging, TestFlight & APNs Guide](IOS_TESTFLIGHT.md).

## 5. Production Boundaries

- On the author's Windows host, the installed Tauri desktop client hosts the runtime at `%LOCALAPPDATA%/Summon Bot/summon-runtime` and reuses existing `D:/Relay-Bot-data` for business data (fresh external installs default to `%APPDATA%\Relay\data` on Windows or `~/Library/Application Support/Relay/data` on macOS). Source `dist/` is strictly a backend build staging area; `D:/Relay-Bot-data/client-releases` is never wiped by backend cleanup and keeps only the current artifact per target.
