English | [简体中文](README.md)

# Summon Bot for iOS

The native iPhone and iPad client shares the `SummonBot` target. It uses Swift 6, SwiftUI and the system Liquid Glass controls in iOS 26. The Xcode project in this repository does not require a cross-platform framework, CocoaPods or XcodeGen.

## Run on a Mac

1. Install Xcode 26 or later with the iOS 26 SDK and clone this repository.
2. Open `ios/Summon.xcodeproj`. Choose the `SummonBot` scheme and an iOS 26 simulator or iPhone.
3. For a device build, select a development team under **Signing & Capabilities** and enable Developer Mode on the iPhone. The project's bundle identifier is `org.lin0.summon` and its team ID is `6Y29E7PSVF`.
4. Choose Run. At first launch, sign in with your Relay Hub account (default Hub URL comes from root `release.json`) and select a paired online host node.

The app connects to an existing Summon Bot API. Bots, model credentials and server capabilities stay on the host. A Mac can run the client against an existing server without starting Node locally. For a self-hosted installation, see the repository's [deployment guide](../docs/DEPLOYMENT.md).

## Native interface

- Group chats and direct messages support text, mentions, replies, pins, files and material references. Room membership, names and pins share a room revision.
- Conversation materials can be viewed, revised, downloaded and shared. Files and photos stay in local drafts before sending. Each message supports up to eight attachments of up to 20 MB each.
- Configure Bot avatars, instructions, default models, resource grants and running state, along with rooms' base attention rules, event subscriptions and reminders.
- Inspect work sessions and internal conversations, send input to the targets reported by the service, read actual output, and request a stop or resume.
- Connection and usage settings include model connections, execution directories, host quotas and token statistics.
- Drafts, attachments and unconfirmed sends survive protocol upgrades and maintenance. Before retrying, the client queries the saved state with the original `clientId`.

Navigation, menus, buttons, forms, sheets and file pickers use native controls. Custom search and input areas use the SwiftUI Liquid Glass API. The server owns the records. The client receives background notifications through production APNs. Connection settings show notification permission and registration status.

## Connections and local development

Prefer HTTPS with a valid certificate. App Transport Security is enabled with only `NSAllowsLocalNetworking` for single-label hostnames and `.local` names. The project has no blanket HTTP exception or predefined exception for arbitrary LAN IP addresses. For local development, the iPhone must be able to route to the host, and the service must accept external connections. On an iPhone, `localhost` means the phone itself.

The access token is stored in the system Keychain. The server address stays in local settings. Model keys belong on the server.

## Project and distribution

The root `release.json` supplies the version. GitHub Actions signs and distributes builds to TestFlight (internal group `Personal` and optional public external group `Alpha Test`). TestFlight handles app updates. Use `npm run release:ios` for a manual archive and pass a local `--export-options` file when exporting an IPA. [TestFlight setup](../docs/IOS_TESTFLIGHT.md) · [Client releases](../docs/CLIENT_RELEASES.md)

Xcode automatically includes new Swift files from `Summon/` in the target. Resource membership excludes `Info.plist`. The project has no test target or third-party packages.

`Assets.xcassets/AppIcon.appiconset` contains the supplied blue layered-cloud icon as a fully opaque 1024-pixel PNG. The in-app `SummonIcon.imageset` and web icon use the same original artwork. iOS applies the rounded icon mask.

For signing and distribution status, match the exact version and build number in GitHub Actions with the build in TestFlight.
