import PhotosUI
import SwiftUI
import UIKit

struct ConnectionSettingsView: View {
    var embedded = false
    @Environment(SummonStore.self) private var store
    @Environment(SummonAppUpdater.self) private var updater
    @Environment(\.summonI18n) private var i18n
    @Environment(\.dismiss) private var dismiss
    @State private var userName = ""
    @State private var didEditName = false
    @State private var avatarPhoto: PhotosPickerItem?
    @State private var savingName = false
    @State private var updatingAvatar = false
    @State private var profileError: String?
    @State private var switching = false
    @State private var showLogoutConfirm = false

    var body: some View {
        if embedded {
            settingsForm
        } else {
            NavigationStack {
                settingsForm
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button(i18n.t("common.done")) { dismiss() } } }
            }
        }
    }

    private var settingsForm: some View {
        Form {
                Section {
                    HStack(spacing: 16) {
                        Image("SummonIcon").resizable().frame(width: 52, height: 52).clipShape(RoundedRectangle(cornerRadius: 14))
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Summon Bot").summonFont(.headline)
                            Text(i18n.t("ios.client_subtitle")).summonFont(.subheadline).foregroundStyle(.secondary)
                            Text(i18n.t("mobile.settings.version", ["version": appVersion]))
                                .summonFont(.caption).foregroundStyle(.secondary)
                        }
                    }.padding(.vertical, 8)
                }
                Section(i18n.t("mobile.settings.account_hub_section")) {
                    LabeledContent(i18n.t("mobile.settings.account_label"), value: store.settings.hubUsername ?? store.userDisplayName)
                    LabeledContent(i18n.t("mobile.settings.hub_label"), value: store.settings.baseURL.isEmpty ? (SummonAPIClient.defaultHubURL.isEmpty ? i18n.t("mobile.settings.unconfigured") : SummonAPIClient.defaultHubURL) : store.settings.baseURL)
                    LabeledContent(i18n.t("mobile.settings.realtime_label"), value: i18n.t(store.isConnected ? "mobile.settings.connected_short" : "mobile.settings.reconnecting_short"))
                    Button(i18n.t("protect.account.logout.trigger"), role: .destructive) {
                        showLogoutConfirm = true
                    }
                }
                Section(i18n.t("mobile.settings.bound_nodes_section", ["count": store.onlineNodes.count])) {
                    if store.hubNodes.isEmpty {
                        Text(i18n.t("mobile.settings.no_nodes")).foregroundStyle(.secondary)
                    } else {
                        ForEach(store.hubNodes) { node in
                            Button {
                                guard node.online, node.id != store.activeNodeID else { return }
                                switching = true
                                Task {
                                    await store.switchNode(node.id)
                                    switching = false
                                }
                            } label: {
                                HStack {
                                    Circle()
                                        .fill(node.online ? Color.green : Color.secondary.opacity(0.45))
                                        .frame(width: 8, height: 8)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(node.name).foregroundStyle(node.online ? .primary : .secondary)
                                        Text(i18n.t(node.online ? "common.online" : "common.offline")).font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if node.id == store.activeNodeID {
                                        Text(i18n.t("mobile.settings.active_node_badge")).font(.caption).foregroundStyle(.secondary)
                                        Image(systemName: "checkmark").foregroundStyle(.tint)
                                    }
                                }
                            }
                            .disabled(!node.online || switching)
                        }
                    }
                }
                Section(i18n.t("mobile.settings.profile_section")) {
                    HStack(spacing: 14) {
                        OwnerAvatarView(
                            name: store.userAvatarFallbackName,
                            signedIn: store.hasOwnerIdentity,
                            size: 56,
                            avatarPath: store.userProfile?.normalizedAvatarPath
                        )
                        .overlay { Circle().strokeBorder(SummonTheme.bubbleStroke, lineWidth: 1) }
                        VStack(alignment: .leading, spacing: 4) {
                            Text(store.userDisplayName)
                                .summonFont(.headline)
                            if updatingAvatar {
                                HStack(spacing: 6) {
                                    ProgressView().controlSize(.small)
                                    Text(i18n.t("mobile.settings.avatar_updating")).summonFont(.caption).foregroundStyle(.secondary)
                                }
                            } else if !store.protocolReady {
                                Text(i18n.t("mobile.settings.profile_offline_hint"))
                                    .summonFont(.caption)
                                    .foregroundStyle(.secondary)
                            } else {
                                Text(i18n.t("mobile.settings.profile_sync_hint"))
                                    .summonFont(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                    .padding(.vertical, 4)
                    PhotosPicker(selection: $avatarPhoto, matching: .images) {
                        Label(i18n.t(store.userProfile?.normalizedAvatarPath == nil ? "mobile.settings.set_avatar" : "mobile.settings.change_avatar"), systemImage: "photo")
                    }
                    .disabled(updatingAvatar || !store.protocolReady)
                    if store.userProfile?.normalizedAvatarPath != nil {
                        Button(i18n.t("mobile.settings.remove_avatar"), role: .destructive) {
                            removeAvatar()
                        }
                        .disabled(updatingAvatar || !store.protocolReady)
                    }
                    let trimmedName = userName.trimmingCharacters(in: .whitespacesAndNewlines)
                    TextField(i18n.t("mobile.settings.display_name"), text: $userName)
                        .onChange(of: userName) { _, newValue in
                            if newValue != store.editableDisplayName {
                                didEditName = true
                            }
                        }
                    if trimmedName.count > 24 {
                        Text(i18n.t("mobile.settings.name_length_hint"))
                            .summonFont(.caption)
                            .foregroundStyle(SummonTheme.warn)
                    }
                    Button {
                        saveDisplayName()
                    } label: {
                        HStack {
                            Text(i18n.t(savingName ? "common.saving" : "mobile.settings.save_display_name"))
                            if savingName {
                                Spacer()
                                ProgressView().controlSize(.small)
                            }
                        }
                    }
                    .disabled(savingName || !store.protocolReady || trimmedName.isEmpty || trimmedName.count > 24 || trimmedName == store.editableDisplayName)
                    if let profileError {
                        InlineError(message: profileError)
                    }
                }
                Section(i18n.t("settings.tab.general")) {
                    SummonLanguageSettingsRow()
                    NavigationLink {
                        SummonDisplaySettingsView(embedded: true)
                    } label: {
                        Label(i18n.t("settings.display.title"), systemImage: "circle.lefthalf.filled")
                    }
                }
                Section(i18n.t("mobile.settings.node_config_section")) {
                    NavigationLink {
                        VaultSettingsView()
                    } label: {
                        Label(i18n.t("connection.vault"), systemImage: "lock.shield")
                    }
                    .disabled(!store.protocolReady)
                    NavigationLink {
                        ModelSettingsView(embedded: true)
                    } label: {
                        Label(i18n.t("settings.tab.models"), systemImage: "cpu")
                    }
                    .disabled(!store.protocolReady)
                    NavigationLink {
                        SummonObjectList(section: .wakeups)
                    } label: {
                        Label(i18n.t("mobile.settings.wakeups_entry"), systemImage: "clock")
                    }
                    .disabled(!store.protocolReady)
                    NavigationLink {
                        SummonObjectList(section: .connections)
                    } label: {
                        Label(i18n.t("mobile.settings.connections_entry"), systemImage: "link")
                    }
                    .disabled(!store.protocolReady)
                }
                Section(i18n.t("mobile.settings.notifications_section")) {
                    Text(SummonPush.shared.localizedStatus(using: i18n)).foregroundStyle(.secondary)
                    Button(i18n.t("mobile.settings.enable_push")) { Task { await SummonPush.shared.enable() } }
                    Link(i18n.t("mobile.settings.open_system_notification_settings"), destination: URL(string: UIApplication.openNotificationSettingsURLString)!)
                    if store.protocolReady {
                        let ps = store.proactiveSettings
                        let implicitOn = ps["implicit_proactive_enabled"].bool != false
                        let quietOn = ps["quiet_hours"]["enabled"].bool != false
                        let quietStart = ps["quiet_hours"]["start"].string ?? "23:00"
                        let quietEnd = ps["quiet_hours"]["end"].string ?? "08:00"
                        Toggle(i18n.t("mobile.settings.allow_ambient_discovery"), isOn: Binding(
                            get: { implicitOn },
                            set: { value in
                                Task { try? await store.updateProactiveSettings(["implicit_proactive_enabled": .bool(value)]) }
                            }
                        ))
                        Toggle(i18n.t("mobile.settings.quiet_hours", ["start": quietStart, "end": quietEnd]), isOn: Binding(
                            get: { quietOn },
                            set: { value in
                                Task {
                                    try? await store.updateProactiveSettings([
                                        "quiet_hours": .object([
                                            "enabled": .bool(value),
                                            "start": .string(quietStart),
                                            "end": .string(quietEnd),
                                        ])
                                    ])
                                }
                            }
                        ))
                        NavigationLink {
                            FieldOverviewSheetView(embedded: true)
                        } label: {
                            Label(i18n.t("mobile.settings.diagnostics_entry"), systemImage: "waveform.path.ecg")
                        }
                    }
                }
                Section(i18n.t("mobile.settings.updates_section")) {
                    LabeledContent(i18n.t("mobile.settings.current_version_label"), value: appVersion)
                    if updater.checking {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(i18n.t("mobile.settings.checking_updates"))
                                .summonFont(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    } else if let latest = updater.latest {
                        Text(i18n.t("ios.update.new_version_testflight", ["version": latest.version]))
                            .summonFont(.footnote)
                            .foregroundStyle(SummonTheme.ok)
                    } else if updater.checked {
                        Text(i18n.t("update.up_to_date"))
                            .summonFont(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        Text(i18n.t("ios.update.hint"))
                            .summonFont(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    if let updateError = updater.localizedError(using: i18n) {
                        InlineError(message: updateError)
                    }
                    Button(i18n.t("update.check")) {
                        updater.check(manual: true)
                    }
                    .disabled(updater.checking)
                    Button {
                        updater.openTestFlight()
                    } label: {
                        Label(
                            updater.latest.map { i18n.t("ios.update.open_testflight_version", ["version": $0.version]) } ?? i18n.t("ios.update.open_testflight"),
                            systemImage: "arrow.up.forward.app"
                        )
                        .foregroundStyle(updater.hasUpdate ? SummonTheme.ok : Color.primary)
                    }
                }
                Section {
                    Text(i18n.t("mobile.settings.local_outbox_footer"))
                        .summonFont(.footnote).foregroundStyle(.secondary)
                }
            }
            .scrollContentBackground(.hidden)
            .navigationTitle(i18n.t("settings.title"))
            .navigationBarTitleDisplayMode(.inline)
            .alert(i18n.t("protect.account.logout.title"), isPresented: $showLogoutConfirm) {
                Button(i18n.t("protect.account.logout.confirm"), role: .destructive) {
                    Task {
                        await store.logoutHub()
                        dismiss()
                    }
                }
                Button(i18n.t("protect.account.logout.cancel"), role: .cancel) {}
            } message: {
                Text(i18n.t("protect.account.logout.body"))
            }
            .onChange(of: store.activeNodeID) { _, _ in
                didEditName = false
                userName = store.editableDisplayName
                profileError = nil
            }
            .task(id: "\(store.activeNodeID ?? ""):\(store.protocolReady)") {
                if !didEditName {
                    userName = store.editableDisplayName
                }
                if store.protocolReady, let fetched = try? await store.fetchUserProfile(), !didEditName {
                    userName = fetched.trimmedDisplayName ?? ""
                }
            }
            .onChange(of: avatarPhoto) { _, item in
                guard let item else { return }
                uploadSelectedAvatar(item)
            }
    }

    private var appVersion: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "" }

    private func saveDisplayName() {
        guard !savingName else { return }
        let trimmed = userName.trimmingCharacters(in: .whitespacesAndNewlines)
        savingName = true
        profileError = nil
        Task {
            defer { savingName = false }
            do {
                let updated = try await store.updateUserDisplayName(trimmed)
                userName = updated.trimmedDisplayName ?? ""
                didEditName = false
            } catch {
                if !Task.isCancelled {
                    profileError = error.localizedDescription
                }
            }
        }
    }

    private func uploadSelectedAvatar(_ item: PhotosPickerItem) {
        guard !updatingAvatar else { return }
        updatingAvatar = true
        profileError = nil
        Task {
            defer {
                avatarPhoto = nil
                updatingAvatar = false
            }
            do {
                guard let rawData = try await item.loadTransferable(type: Data.self) else {
                    throw SummonAPIError.http(0, SummonI18n.active.t("mobile.error.image_unreadable"))
                }
                let dataUrl = try await Task.detached(priority: .userInitiated) {
                    try Self.encodeUserAvatarDataURL(from: rawData)
                }.value
                _ = try await store.uploadUserAvatar(dataUrl: dataUrl)
            } catch {
                if !Task.isCancelled {
                    profileError = error.localizedDescription
                }
            }
        }
    }

    private func removeAvatar() {
        guard !updatingAvatar else { return }
        updatingAvatar = true
        profileError = nil
        Task {
            defer { updatingAvatar = false }
            do {
                _ = try await store.deleteUserAvatar()
            } catch {
                if !Task.isCancelled {
                    profileError = error.localizedDescription
                }
            }
        }
    }

    private nonisolated static func encodeUserAvatarDataURL(from rawData: Data) throws -> String {
        guard let image = UIImage(data: rawData), image.size.width > 0, image.size.height > 0 else {
            throw SummonAPIError.http(0, SummonI18n.active.t("mobile.error.image_unreadable"))
        }
        let targetSide: CGFloat = 512
        let scale = max(targetSide / image.size.width, targetSide / image.size.height)
        let drawSize = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let drawOrigin = CGPoint(x: (targetSide - drawSize.width) / 2, y: (targetSide - drawSize.height) / 2)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let rendered = UIGraphicsImageRenderer(size: CGSize(width: targetSide, height: targetSide), format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: CGSize(width: targetSide, height: targetSide)))
            image.draw(in: CGRect(origin: drawOrigin, size: drawSize))
        }
        guard let jpeg = rendered.jpegData(compressionQuality: 0.9) else {
            throw SummonAPIError.http(0, SummonI18n.active.t("mobile.error.image_compress_failed"))
        }
        if jpeg.count > 1024 * 1024 {
            throw SummonAPIError.http(413, SummonI18n.active.t("mobile.error.avatar_too_large"))
        }
        return "data:image/jpeg;base64," + jpeg.base64EncodedString()
    }
}

struct SummonConnectionGuideView: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.summonI18n) private var i18n
    @State private var isRegister = false
    @State private var hubURL = SummonAPIClient.defaultHubURL
    @State private var inviteCode = ""
    @State private var username = ""
    @State private var displayName = ""
    @State private var password = ""
    @State private var showAdvanced = ![SummonAPIClient.discoveryHub, SummonAPIClient.mainlandHub, SummonAPIClient.globalHub].contains(SummonAPIClient.defaultHubURL)
    @State private var saving = false
    @State private var failure: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack(alignment: .center) {
                    Image("SummonIcon").resizable().frame(width: 52, height: 52).clipShape(RoundedRectangle(cornerRadius: 14))
                    Spacer()
                    SummonLanguageGlobeButton(showCurrentLabel: true)
                }
                Text("Summon Bot").font(.largeTitle.bold())
                Text(i18n.t("mobile.guide.subtitle"))
                    .padding(14).background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 16))
                Picker(i18n.t("mobile.guide.mode"), selection: $isRegister) {
                    Text(i18n.t("mobile.guide.tab_login")).tag(false)
                    Text(i18n.t("mobile.guide.tab_register")).tag(true)
                }
                .pickerStyle(.segmented)

                if isRegister {
                    TextField("\(i18n.t("mobile.guide.invite_code"))（\(i18n.t("mobile.guide.invite_placeholder"))）", text: $inviteCode)
                        .textInputAutocapitalization(.characters).autocorrectionDisabled()
                        .textFieldStyle(.roundedBorder)
                }
                TextField(i18n.t("mobile.guide.username"), text: $username)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                if isRegister {
                    TextField(i18n.t("mobile.guide.display_name_optional"), text: $displayName)
                        .textFieldStyle(.roundedBorder)
                }
                SecureField(i18n.t(isRegister ? "mobile.guide.password_min" : "mobile.guide.password"), text: $password)
                    .textContentType(isRegister ? .newPassword : .password)
                    .textFieldStyle(.roundedBorder)

                Picker(i18n.t("mobile.guide.region"), selection: $hubURL) {
                    Text(i18n.t("mobile.guide.region_auto")).tag(SummonAPIClient.discoveryHub)
                    Text(i18n.t("mobile.guide.region_cn")).tag(SummonAPIClient.mainlandHub)
                    Text(i18n.t("mobile.guide.region_global")).tag(SummonAPIClient.globalHub)
                    if ![SummonAPIClient.discoveryHub, SummonAPIClient.mainlandHub, SummonAPIClient.globalHub].contains(hubURL) {
                        Text(i18n.t("mobile.guide.region_custom")).tag(hubURL)
                    }
                }.pickerStyle(.segmented).disabled(saving)

                DisclosureGroup(i18n.t(showAdvanced ? "mobile.guide.custom_hub_hide" : "mobile.guide.custom_hub_show"), isExpanded: $showAdvanced) {
                    TextField(SummonAPIClient.defaultHubURL.isEmpty ? "https://hub.example.com" : SummonAPIClient.defaultHubURL, text: $hubURL)
                        .keyboardType(.URL).textContentType(.URL)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .textFieldStyle(.roundedBorder)
                        .padding(.top, 6)
                }
                .font(.footnote)
                .foregroundStyle(.secondary)

                Button {
                    submit()
                } label: {
                    HStack {
                        Spacer()
                        Text(i18n.t(isRegister ? "mobile.guide.register_connect" : "account.sign_in"))
                        Spacer()
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(saving || username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.isEmpty || (hubURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && SummonAPIClient.defaultHubURL.isEmpty) || (isRegister && inviteCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))

                if saving { ProgressView(i18n.t("mobile.guide.connecting")) }
                if let failure { InlineError(message: failure) }
                else if let migrationError = store.errorMessage { InlineError(message: migrationError) }
            }.padding(24)
        }.background(SummonTheme.background)
    }

    private func submit() {
        saving = true
        failure = nil
        Task {
            defer { saving = false }
            do {
                if isRegister {
                    try await store.registerHub(baseURL: hubURL, inviteCode: inviteCode, username: username, password: password, displayName: displayName)
                } else {
                    try await store.loginHub(baseURL: hubURL, username: username, password: password)
                }
            } catch {
                failure = error.localizedDescription
            }
        }
    }
}

private struct VaultFieldDraft: Identifiable {
    let id = UUID()
    var key: String
    var originalKey: String = ""
    var label: String
    var value: String
    var hasExisting: Bool = false
    var isSecret: Bool
    var envName: String
}

struct VaultSettingsView: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.summonI18n) private var i18n
    @State private var items: [SummonVaultItem] = []
    @State private var protection: SummonVaultProtection?
    @State private var query = ""
    @State private var revealedKeys: Set<String> = []
    @State private var revealedValues: [String: String] = [:]
    @State private var loading = false
    @State private var errorMessage: String?
    @State private var noticeText: String?
    @State private var editingItem: SummonVaultItem?
    @State private var deletingItem: SummonVaultItem?
    @State private var showingNewEditor = false

    private var filteredItems: [SummonVaultItem] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return items }
        return items.filter { item in
            let hay = ([item.id, item.name, item.category ?? "", item.note ?? ""]
                + (item.http_policy?.allowed_hosts ?? [])
                + item.fields.flatMap { [$0.key, $0.displayLabel, $0.env_name ?? ""] }).joined(separator: " ").lowercased()
            return hay.contains(q)
        }
    }

    var body: some View {
        List {
            if let protection {
                Section {
                    HStack(spacing: 8) {
                        Image(systemName: "lock.shield")
                            .foregroundStyle(SummonTheme.ok)
                        Text(i18n.t("mobile.vault.banner_desc", ["protection": protection.label]))
                            .summonFont(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            if let errorMessage {
                Section { InlineError(message: errorMessage) }
            }
            if let noticeText {
                Section {
                    Text(noticeText)
                        .summonFont(.caption)
                        .foregroundStyle(SummonTheme.ok)
                }
            }
            if loading && items.isEmpty {
                Section {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(i18n.t("mobile.vault.loading")).foregroundStyle(.secondary)
                    }
                }
            } else if filteredItems.isEmpty {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(i18n.t(items.isEmpty ? "mobile.vault.empty" : "mobile.vault.no_match"))
                            .summonFont(.subheadline, weight: .semibold)
                        Text(i18n.t("mobile.vault.empty_desc", ["handle": "{{vault:id.key}}"]))
                            .summonFont(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                }
            } else {
                ForEach(filteredItems) { item in
                    Section {
                        if let note = item.note, !note.isEmpty {
                            Text(note)
                                .summonFont(.caption)
                                .foregroundStyle(.secondary)
                        }
                        if let hosts = item.http_policy?.allowed_hosts, !hosts.isEmpty {
                            Text(i18n.t("mobile.vault.allowed_hosts", ["hosts": hosts.joined(separator: ", ")]))
                                .font(.system(.caption2, design: .monospaced))
                                .foregroundStyle(.secondary)
                        }
                        ForEach(item.fields) { field in
                            let revealKey = "\(item.id).\(field.key)"
                            let isRevealed = !field.isSecret || (revealedKeys.contains(revealKey) && revealedValues[revealKey] != nil)
                            let isMasked = field.isSecret && !isRevealed
                            let displayValue = field.isSecret ? (revealedValues[revealKey] ?? "") : (field.value ?? "")
                            let placeholder = field.placeholder ?? "{{vault:\(item.id).\(field.key)}}"
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(field.displayLabel)
                                        .summonFont(.caption, weight: .semibold)
                                        .foregroundStyle(.secondary)
                                    Spacer()
                                    if field.isSecret {
                                        Button {
                                            if revealedKeys.contains(revealKey) {
                                                revealedKeys.remove(revealKey)
                                                revealedValues.removeValue(forKey: revealKey)
                                            } else {
                                                Task { await revealField(itemID: item.id, fieldKey: field.key, revealKey: revealKey) }
                                            }
                                        } label: {
                                            Image(systemName: isMasked ? "eye" : "eye.slash")
                                                .font(.system(size: 13))
                                        }
                                        .buttonStyle(.plain)
                                        .accessibilityLabel(i18n.t(isMasked ? "mobile.vault.reveal_a11y" : "mobile.vault.hide_a11y"))
                                    }
                                    Button {
                                        Task { await copyFieldValue(itemID: item.id, field: field, revealKey: revealKey) }
                                    } label: {
                                        Image(systemName: "doc.on.doc")
                                            .font(.system(size: 13))
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel(i18n.t("mobile.vault.copy_value_a11y"))
                                }
                                Text(isMasked ? "••••••••" : (displayValue.isEmpty ? i18n.t("mobile.vault.empty_value") : displayValue))
                                    .font(.system(.caption, design: .monospaced))
                                    .foregroundStyle(isMasked ? .secondary : .primary)
                                    .textSelection(.enabled)
                                Button {
                                    UIPasteboard.general.string = placeholder
                                    noticeText = i18n.t("mobile.vault.copied_placeholder", ["placeholder": placeholder])
                                } label: {
                                    Text(placeholder)
                                        .font(.system(.caption2, design: .monospaced))
                                        .foregroundStyle(SummonTheme.ok)
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(SummonTheme.ok.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.vertical, 2)
                        }
                    } header: {
                        HStack {
                            Text("\(item.name) (\(item.id))")
                            Spacer()
                            Button(i18n.t("common.edit")) { editingItem = item }
                                .font(.caption)
                            Button(i18n.t("protect.vault.delete.trigger"), role: .destructive) {
                                deletingItem = item
                            }
                            .font(.caption)
                        }
                    }
                }
            }
        }
        .searchable(text: $query, prompt: Text(i18n.t("mobile.vault.search_placeholder")))
        .navigationTitle(i18n.t("connection.vault"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    showingNewEditor = true
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel(i18n.t("mobile.vault.new_entry"))
            }
        }
        .refreshable { await reload() }
        .task { await reload() }
        .onDisappear {
            revealedKeys.removeAll()
            revealedValues.removeAll()
        }
        .alert(
            i18n.t("protect.vault.delete.title"),
            isPresented: Binding(get: { deletingItem != nil }, set: { if !$0 { deletingItem = nil } })
        ) {
            Button(i18n.t("protect.vault.delete.confirm"), role: .destructive) {
                if let item = deletingItem {
                    deletingItem = nil
                    Task { await deleteItem(item) }
                }
            }
            Button(i18n.t("protect.vault.delete.cancel"), role: .cancel) { deletingItem = nil }
        } message: {
            if let item = deletingItem {
                Text(i18n.t("protect.vault.delete.body", ["name": item.name]))
            }
        }
        .sheet(isPresented: $showingNewEditor) {
            VaultItemEditorSheet(existing: nil) { await reload() }
        }
        .sheet(item: $editingItem) { item in
            VaultItemEditorSheet(existing: item) { await reload() }
        }
    }

    private func reload() async {
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            let result = try await store.fetchVault()
            protection = result.protection
            items = result.items
            revealedKeys.removeAll()
            revealedValues.removeAll()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func revealField(itemID: String, fieldKey: String, revealKey: String) async {
        errorMessage = nil
        do {
            let value = try await store.revealVaultField(id: itemID, key: fieldKey)
            revealedValues[revealKey] = value
            revealedKeys.insert(revealKey)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func copyFieldValue(itemID: String, field: SummonVaultField, revealKey: String) async {
        errorMessage = nil
        do {
            let value: String
            if !field.isSecret {
                value = field.value ?? ""
            } else if let cached = revealedValues[revealKey] {
                value = cached
            } else {
                value = try await store.revealVaultField(id: itemID, key: field.key)
            }
            UIPasteboard.general.string = value
            noticeText = i18n.t("mobile.vault.copied_field", ["name": field.displayLabel])
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func deleteItem(_ item: SummonVaultItem) async {
        do {
            try await store.deleteVaultItem(item.id)
            noticeText = i18n.t("mobile.vault.deleted_entry", ["name": item.name])
            await reload()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct VaultItemEditorSheet: View {
    let existing: SummonVaultItem?
    let onSaved: () async -> Void
    @Environment(SummonStore.self) private var store
    @Environment(\.summonI18n) private var i18n
    @Environment(\.dismiss) private var dismiss

    @State private var id: String
    @State private var name: String
    @State private var category: String
    @State private var note: String
    @State private var allowedHostsText: String
    @State private var fields: [VaultFieldDraft]
    @State private var saving = false
    @State private var errorMessage: String?

    init(existing: SummonVaultItem?, onSaved: @escaping () async -> Void) {
        self.existing = existing
        self.onSaved = onSaved
        _id = State(initialValue: existing?.id ?? "")
        _name = State(initialValue: existing?.name ?? "")
        _category = State(initialValue: existing?.category ?? "server")
        _note = State(initialValue: existing?.note ?? "")
        _allowedHostsText = State(initialValue: (existing?.http_policy?.allowed_hosts ?? []).joined(separator: ", "))
        if let existing, !existing.fields.isEmpty {
            _fields = State(initialValue: existing.fields.map {
                VaultFieldDraft(
                    key: $0.key,
                    originalKey: $0.key,
                    label: $0.displayLabel,
                    value: $0.isSecret ? "" : ($0.value ?? ""),
                    hasExisting: $0.has_value != false,
                    isSecret: $0.isSecret,
                    envName: $0.env_name ?? ""
                )
            })
        } else {
            let activeI18n = SummonI18n.active
            _fields = State(initialValue: [
                VaultFieldDraft(key: "host", label: activeI18n.t("mobile.vault.field_host_default"), value: "", isSecret: false, envName: ""),
                VaultFieldDraft(key: "secret", label: activeI18n.t("mobile.vault.field_secret_default"), value: "", isSecret: true, envName: ""),
            ])
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section(i18n.t("mobile.vault.basic_info")) {
                    TextField(i18n.t("mobile.vault.name_placeholder"), text: $name)
                    TextField(i18n.t("mobile.vault.id_placeholder"), text: $id)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .disabled(existing != nil)
                    Picker(i18n.t("mobile.vault.category_label"), selection: $category) {
                        Text(i18n.t("mobile.vault.cat_server")).tag("server")
                        Text(i18n.t("mobile.vault.cat_account")).tag("account")
                        Text("Token / API Key").tag("token")
                        Text(i18n.t("mobile.vault.cat_url")).tag("url")
                        Text(i18n.t("mobile.vault.cat_env")).tag("env")
                        Text(i18n.t("mobile.vault.cat_general")).tag("general")
                    }
                    TextField(i18n.t("mobile.vault.note_placeholder"), text: $note)
                    TextField(i18n.t("mobile.vault.allowed_hosts_placeholder"), text: $allowedHostsText)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                Section(i18n.t("mobile.vault.fields_section")) {
                    ForEach($fields) { $field in
                        let keepBlank = field.hasExisting && field.isSecret
                        VStack(alignment: .leading, spacing: 8) {
                            TextField(i18n.t("mobile.vault.field_label_placeholder"), text: $field.label)
                            TextField(i18n.t("mobile.vault.field_key_placeholder"), text: $field.key)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            if field.isSecret {
                                SecureField(i18n.t(keepBlank ? "mobile.vault.field_value_keep" : "mobile.vault.field_value_placeholder"), text: $field.value)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                            } else {
                                TextField(i18n.t("mobile.vault.field_value_placeholder"), text: $field.value)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                            }
                            Toggle(i18n.t("mobile.vault.field_secret_mask"), isOn: $field.isSecret)
                            TextField(i18n.t("mobile.vault.field_env_placeholder"), text: $field.envName)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                        }
                        .padding(.vertical, 4)
                    }
                    .onDelete { offsets in
                        if fields.count > 1 { fields.remove(atOffsets: offsets) }
                    }
                    Button {
                        fields.append(VaultFieldDraft(key: "", label: "", value: "", isSecret: true, envName: ""))
                    } label: {
                        Label(i18n.t("mobile.vault.add_field"), systemImage: "plus.circle")
                    }
                }
                if let errorMessage {
                    Section { InlineError(message: errorMessage) }
                }
            }
            .navigationTitle(i18n.t(existing == nil ? "mobile.vault.new_entry" : "mobile.vault.edit_entry"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(i18n.t("mobile.protect.secret.cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(i18n.t(saving ? "mobile.protect.secret.saving" : "mobile.protect.secret.save")) {
                        save()
                    }
                    .disabled(saving || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }

    private func save() {
        let validFields = fields.compactMap { f -> SummonVaultField? in
            let lbl = f.label.trimmingCharacters(in: .whitespacesAndNewlines)
            let k = f.key.trimmingCharacters(in: .whitespacesAndNewlines)
            let keepExisting = f.hasExisting && f.value.isEmpty
            guard (!f.value.isEmpty || keepExisting), (!lbl.isEmpty || !k.isEmpty) else { return nil }
            let env = f.envName.trimmingCharacters(in: .whitespacesAndNewlines)
            return SummonVaultField(
                key: k.isEmpty ? lbl : k,
                label: lbl.isEmpty ? k : lbl,
                value: keepExisting ? nil : f.value,
                secret: f.isSecret,
                env_name: env.isEmpty ? nil : env,
                placeholder: nil,
                keep_existing: keepExisting ? true : nil,
                original_key: f.originalKey.isEmpty ? nil : f.originalKey
            )
        }
        guard !validFields.isEmpty else {
            errorMessage = i18n.t("mobile.vault.err_field_required")
            return
        }
        let hosts = allowedHostsText
            .components(separatedBy: CharacterSet(charactersIn: ",，;\n\t "))
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        saving = true
        errorMessage = nil
        Task {
            defer { saving = false }
            do {
                _ = try await store.saveVaultItem(
                    id: id.isEmpty ? nil : id,
                    name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                    category: category,
                    note: note.trimmingCharacters(in: .whitespacesAndNewlines),
                    fields: validFields,
                    allowedHosts: hosts,
                    baseUrl: existing?.http_policy?.base_url
                )
                await onSaved()
                dismiss()
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }
}
