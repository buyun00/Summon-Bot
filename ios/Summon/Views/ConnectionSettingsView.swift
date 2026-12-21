import PhotosUI
import SwiftUI
import UIKit

struct ConnectionSettingsView: View {
    var embedded = false
    @Environment(SummonStore.self) private var store
    @Environment(SummonAppUpdater.self) private var updater
    @Environment(\.dismiss) private var dismiss
    @State private var userName = ""
    @State private var didEditName = false
    @State private var avatarPhoto: PhotosPickerItem?
    @State private var savingName = false
    @State private var updatingAvatar = false
    @State private var profileError: String?
    @State private var switching = false

    var body: some View {
        if embedded {
            settingsForm
        } else {
            NavigationStack {
                settingsForm
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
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
                            Text("iOS 原生客户端").summonFont(.subheadline).foregroundStyle(.secondary)
                            Text("版本 \(appVersion)")
                                .summonFont(.caption).foregroundStyle(.secondary)
                        }
                    }.padding(.vertical, 8)
                }
                Section("账号与中枢") {
                    LabeledContent("账号", value: store.settings.hubUsername ?? store.userDisplayName)
                    LabeledContent("中枢", value: store.settings.baseURL.isEmpty ? (SummonAPIClient.defaultHubURL.isEmpty ? "未配置" : SummonAPIClient.defaultHubURL) : store.settings.baseURL)
                    LabeledContent("实时连接", value: store.isConnected ? "已连接" : "重连中")
                    Button("退出账号", role: .destructive) {
                        Task {
                            await store.logoutHub()
                            dismiss()
                        }
                    }
                }
                Section("已绑定电脑节点（\(store.onlineNodes.count) 台在线）") {
                    if store.hubNodes.isEmpty {
                        Text("暂无已绑定电脑，请在电脑上登录同一账号。").foregroundStyle(.secondary)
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
                                        Text(node.online ? "在线" : "离线").font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if node.id == store.activeNodeID {
                                        Text("当前配置").font(.caption).foregroundStyle(.secondary)
                                        Image(systemName: "checkmark").foregroundStyle(.tint)
                                    }
                                }
                            }
                            .disabled(!node.online || switching)
                        }
                    }
                }
                Section("个人资料") {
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
                                    Text("正在更新头像…").summonFont(.caption).foregroundStyle(.secondary)
                                }
                            } else if !store.protocolReady {
                                Text("连接在线电脑后可修改头像与显示名称")
                                    .summonFont(.caption)
                                    .foregroundStyle(.secondary)
                            } else {
                                Text("头像与显示名称将在各端同步")
                                    .summonFont(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                    .padding(.vertical, 4)
                    PhotosPicker(selection: $avatarPhoto, matching: .images) {
                        Label(store.userProfile?.normalizedAvatarPath == nil ? "设置头像" : "更换头像", systemImage: "photo")
                    }
                    .disabled(updatingAvatar || !store.protocolReady)
                    if store.userProfile?.normalizedAvatarPath != nil {
                        Button("移除头像", role: .destructive) {
                            removeAvatar()
                        }
                        .disabled(updatingAvatar || !store.protocolReady)
                    }
                    let trimmedName = userName.trimmingCharacters(in: .whitespacesAndNewlines)
                    TextField("显示名称", text: $userName)
                        .onChange(of: userName) { _, newValue in
                            if newValue != store.editableDisplayName {
                                didEditName = true
                            }
                        }
                    if trimmedName.count > 24 {
                        Text("名字需要 1–24 个字")
                            .summonFont(.caption)
                            .foregroundStyle(SummonTheme.warn)
                    }
                    Button {
                        saveDisplayName()
                    } label: {
                        HStack {
                            Text(savingName ? "正在保存…" : "保存显示名称")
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
                Section("通用") {
                    NavigationLink {
                        SummonDisplaySettingsView(embedded: true)
                    } label: {
                        Label("显示与外观", systemImage: "circle.lefthalf.filled")
                    }
                }
                Section("当前电脑的模型与配置") {
                    NavigationLink {
                        VaultSettingsView()
                    } label: {
                        Label("凭据保险箱", systemImage: "lock.shield")
                    }
                    .disabled(!store.protocolReady)
                    NavigationLink {
                        ModelSettingsView(embedded: true)
                    } label: {
                        Label("模型与引擎", systemImage: "cpu")
                    }
                    .disabled(!store.protocolReady)
                    NavigationLink {
                        SummonObjectList(section: .wakeups)
                    } label: {
                        Label("订阅与提醒", systemImage: "clock")
                    }
                    .disabled(!store.protocolReady)
                    NavigationLink {
                        SummonObjectList(section: .connections)
                    } label: {
                        Label("执行连接与目录", systemImage: "link")
                    }
                    .disabled(!store.protocolReady)
                }
                Section("消息通知") {
                    Text(SummonPush.shared.status).foregroundStyle(.secondary)
                    Button("启用消息通知") { Task { await SummonPush.shared.enable() } }
                    Link("打开系统通知设置", destination: URL(string: UIApplication.openNotificationSettingsURLString)!)
                    if store.protocolReady {
                        let ps = store.proactiveSettings
                        let implicitOn = ps["implicit_proactive_enabled"].bool != false
                        let quietOn = ps["quiet_hours"]["enabled"].bool != false
                        let quietStart = ps["quiet_hours"]["start"].string ?? "23:00"
                        let quietEnd = ps["quiet_hours"]["end"].string ?? "08:00"
                        Toggle("允许后台隐式主动提醒", isOn: Binding(
                            get: { implicitOn },
                            set: { value in
                                Task { try? await store.updateProactiveSettings(["implicit_proactive_enabled": .bool(value)]) }
                            }
                        ))
                        Toggle("全局勿扰（\(quietStart)–\(quietEnd)）", isOn: Binding(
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
                            Label("后台运行诊断", systemImage: "waveform.path.ecg")
                        }
                    }
                }
                Section("客户端更新") {
                    LabeledContent("当前版本", value: appVersion)
                    if updater.checking {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text("正在检查更新…")
                                .summonFont(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    } else if let latest = updater.latest {
                        Text("发现新版本 v\(latest.version)，可前往 TestFlight 更新。")
                            .summonFont(.footnote)
                            .foregroundStyle(SummonTheme.ok)
                    } else if updater.checked {
                        Text("已是最新版本。")
                            .summonFont(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        Text("检查最新版本并通过 TestFlight 更新。")
                            .summonFont(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    if let updateError = updater.error {
                        InlineError(message: updateError)
                    }
                    Button("检查更新") {
                        updater.check(manual: true)
                    }
                    .disabled(updater.checking)
                    Button {
                        updater.openTestFlight()
                    } label: {
                        Label(
                            updater.latest.map { "前往 TestFlight 更新 v\($0.version)" } ?? "打开 TestFlight",
                            systemImage: "arrow.up.forward.app"
                        )
                        .foregroundStyle(updater.hasUpdate ? SummonTheme.ok : Color.primary)
                    }
                }
                Section {
                    Text("草稿和待确认的发送保存在这台设备。重新连接后，可按原发送记录查询保存状态。")
                        .summonFont(.footnote).foregroundStyle(.secondary)
                }
            }
            .scrollContentBackground(.hidden)
            .navigationTitle("设置")
            .navigationBarTitleDisplayMode(.inline)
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
                    throw SummonAPIError.http(0, "无法读取所选图片，请换一张。")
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
            throw SummonAPIError.http(0, "无法读取所选图片，请换一张。")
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
            throw SummonAPIError.http(0, "无法压缩所选图片，请换一张。")
        }
        if jpeg.count > 1024 * 1024 {
            throw SummonAPIError.http(413, "头像不能超过 1 MB，请换一张")
        }
        return "data:image/jpeg;base64," + jpeg.base64EncodedString()
    }
}

struct SummonConnectionGuideView: View {
    @Environment(SummonStore.self) private var store
    @State private var isRegister = false
    @State private var hubURL = SummonAPIClient.defaultHubURL
    @State private var inviteCode = ""
    @State private var username = ""
    @State private var displayName = ""
    @State private var password = ""
    @State private var showAdvanced = SummonAPIClient.defaultHubURL.isEmpty
    @State private var saving = false
    @State private var failure: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Image("SummonIcon").resizable().frame(width: 52, height: 52).clipShape(RoundedRectangle(cornerRadius: 14))
                Text("Summon Bot").font(.largeTitle.bold())
                Text("登录中枢账号，同时连接并管理你名下所有在线电脑。")
                    .padding(14).background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 16))
                Picker("模式", selection: $isRegister) {
                    Text("账号登录").tag(false)
                    Text("邀请码注册").tag(true)
                }
                .pickerStyle(.segmented)

                if isRegister {
                    TextField("邀请码（例如 SUMMON-XXXX-XXXX-XXXX）", text: $inviteCode)
                        .textInputAutocapitalization(.characters).autocorrectionDisabled()
                        .textFieldStyle(.roundedBorder)
                }
                TextField("用户名", text: $username)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                if isRegister {
                    TextField("显示名称（可选）", text: $displayName)
                        .textFieldStyle(.roundedBorder)
                }
                SecureField(isRegister ? "密码（至少 8 位）" : "密码", text: $password)
                    .textContentType(isRegister ? .newPassword : .password)
                    .textFieldStyle(.roundedBorder)

                DisclosureGroup("自定义中枢服务器地址", isExpanded: $showAdvanced) {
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
                        Text(isRegister ? "注册并连接" : "登录")
                        Spacer()
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(saving || username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.isEmpty || (hubURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && SummonAPIClient.defaultHubURL.isEmpty) || (isRegister && inviteCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))

                if saving { ProgressView("正在连接中枢…") }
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
    @State private var items: [SummonVaultItem] = []
    @State private var protection: SummonVaultProtection?
    @State private var query = ""
    @State private var revealedKeys: Set<String> = []
    @State private var revealedValues: [String: String] = [:]
    @State private var loading = false
    @State private var errorMessage: String?
    @State private var noticeText: String?
    @State private var editingItem: SummonVaultItem?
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
                        Text("\(protection.label) · 点击小眼睛按需解密查看，AI 仅见替代符")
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
                        Text("正在加载保险箱…").foregroundStyle(.secondary)
                    }
                }
            } else if filteredItems.isEmpty {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(items.isEmpty ? "保险箱暂时为空" : "未找到匹配条目")
                            .summonFont(.subheadline, weight: .semibold)
                        Text("集中加密保存服务器 SSH、账号密码、Token 与链接；点击小眼睛按需解密查看，AI 仅见 {{vault:代号.字段}} 替代符。")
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
                            Text("代理白名单：\(hosts.joined(separator: ", "))")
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
                                    }
                                    Button {
                                        Task { await copyFieldValue(itemID: item.id, field: field, revealKey: revealKey) }
                                    } label: {
                                        Image(systemName: "doc.on.doc")
                                            .font(.system(size: 13))
                                    }
                                    .buttonStyle(.plain)
                                }
                                Text(isMasked ? "••••••••" : displayValue)
                                    .font(.system(.caption, design: .monospaced))
                                    .foregroundStyle(isMasked ? .secondary : .primary)
                                    .textSelection(.enabled)
                                Button {
                                    UIPasteboard.general.string = placeholder
                                    noticeText = "已复制替代符 \(placeholder)"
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
                            Button("编辑") { editingItem = item }
                                .font(.caption)
                            Button("删除", role: .destructive) {
                                Task { await deleteItem(item) }
                            }
                            .font(.caption)
                        }
                    }
                }
            }
        }
        .searchable(text: $query, prompt: "搜索名称、代号、字段")
        .navigationTitle("凭据保险箱")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    showingNewEditor = true
                } label: {
                    Image(systemName: "plus")
                }
            }
        }
        .refreshable { await reload() }
        .task { await reload() }
        .onDisappear {
            revealedKeys.removeAll()
            revealedValues.removeAll()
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
            noticeText = "已复制「\(field.displayLabel)」"
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func deleteItem(_ item: SummonVaultItem) async {
        do {
            try await store.deleteVaultItem(item.id)
            noticeText = "已删除「\(item.name)」"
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
            _fields = State(initialValue: [
                VaultFieldDraft(key: "host", label: "地址 / 链接", value: "", isSecret: false, envName: ""),
                VaultFieldDraft(key: "secret", label: "密码 / Token", value: "", isSecret: true, envName: ""),
            ])
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("基本信息") {
                    TextField("名称（如：阿里云服务器）", text: $name)
                    TextField("短代号（留空自动生成）", text: $id)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .disabled(existing != nil)
                    Picker("分类", selection: $category) {
                        Text("服务器 / SSH").tag("server")
                        Text("账号密码").tag("account")
                        Text("Token / API Key").tag("token")
                        Text("链接地址").tag("url")
                        Text("环境变量").tag("env")
                        Text("其他").tag("general")
                    }
                    TextField("备注（AI 可见用途，勿写密码）", text: $note)
                    TextField("允许 HTTP 代理域名（逗号分隔，选填）", text: $allowedHostsText)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                Section("字段（仅本机加密存储，AI 仅见替代符）") {
                    ForEach($fields) { $field in
                        let keepBlank = field.hasExisting && field.isSecret
                        VStack(alignment: .leading, spacing: 8) {
                            TextField("字段名（如 密码 / 地址）", text: $field.label)
                            TextField("英文键（如 password）", text: $field.key)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            if field.isSecret {
                                SecureField(keepBlank ? "已加密保存（留空保持不变，输入可覆盖）" : "真实值", text: $field.value)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                            } else {
                                TextField("真实值", text: $field.value)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                            }
                            Toggle("保密遮罩", isOn: $field.isSecret)
                            TextField("可选环境变量名（如 GITHUB_TOKEN）", text: $field.envName)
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
                        Label("添加字段", systemImage: "plus.circle")
                    }
                }
                if let errorMessage {
                    Section { InlineError(message: errorMessage) }
                }
            }
            .navigationTitle(existing == nil ? "新建条目" : "编辑条目")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中…" : "保存") {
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
            errorMessage = "请至少填写一个有效字段"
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
