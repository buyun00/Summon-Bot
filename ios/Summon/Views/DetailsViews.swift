import SwiftUI
import PhotosUI

struct BotDetailsView: View {
    @Environment(SummonStore.self) private var store
    let botID: String
    @State private var current: SummonBot?
    @State private var name = ""
    @State private var instructions = ""
    @State private var modelConnection = ""
    @State private var modelName = ""
    @State private var thinking = ""
    @State private var avatar = SummonAvatar()
    @State private var photo: PhotosPickerItem?
    @State private var access = SummonJSONValue.null
    @State private var workspaces: [SummonJSONValue] = []
    @State private var models: [SummonJSONValue] = []
    @State private var selectedModels: Set<String> = []
    @State private var selectedWorkspaces: Set<String> = []
    @State private var busy = false
    @State private var error: String?

    private var bot: SummonBot? { current ?? store.bot(id: botID) }
    private var canEdit: Bool { store.protocolReady && current?.revision != nil && !busy }
    private var accessPath: String { "/api/bots/\(SummonAPIClient.component(botID))/access" }

    var body: some View {
        Form {
            HStack {
                Spacer()
                BotAvatar(shape: avatar.shape, color: avatar.color, image: avatar.image, size: 100,
                          secondary: avatar.secondary, ink: avatar.ink, paper: avatar.paper,
                          motion: store.botMotion(for: botID), animated: true, identity: botID)
                Spacer()
            }.listRowBackground(Color.clear)
            Section("头像") {
                DisclosureGroup("选择头像") { AvatarPicker(avatar: $avatar).padding(.vertical, 12) }
                PhotosPicker(selection: $photo, matching: .images) { Label("使用自己的图片", systemImage: "photo") }
                Button("保存头像") { run { if let bot { current = try await store.setAvatar(avatar, bot: bot) } } }
                    .disabled(!store.protocolReady || busy || bot == nil)
            }
            Section("Bot 设置") {
                TextField("名称", text: $name)
                TextField("行为指令", text: $instructions, axis: .vertical).lineLimit(4...12)
                Picker("模型连接", selection: $modelConnection) {
                    Text("未绑定模型").tag("")
                    ForEach(models.filter { item in
                        let id = item["id"].stringValue
                        return access["model_ids"].array?.contains(.string(id)) == true || id == current?.model?["connection_id"].string
                    }, id: \.prettyPrinted) { item in
                        let baseName = item["name"].string ?? item["id"].stringValue
                        let suffix = item["vision"]["status"].stringValue == "unsupported" ? "（不支持看图）" : ""
                        Text("\(baseName)\(suffix)").tag(item["id"].stringValue)
                    }
                    if let id = current?.model?["connection_id"].string,
                       !models.contains(where: { $0["id"].string == id }) { Text(id + " · 当前绑定").tag(id) }
                }
                if !modelConnection.isEmpty {
                    let entry = models.first { $0["id"].string == modelConnection }
                    let known = modelName.isEmpty || modelName == entry?["model"].string
                    TextField("模型名称", text: $modelName, prompt: Text("留空使用连接配置")).autocorrectionDisabled()
                    ModelThinkingField(label: "推理强度", defaultLabel: "继承连接", suggestions: known ? entry?["thinkingLevels"].array : nil, value: $thinking)
                }
                Button("保存 Bot 设置") { run { try await saveBot() } }.disabled(!canEdit || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            if let current {
                Section("控制") {
                    LabeledContent("运行控制", value: current.isPaused ? "已暂停" : "启用")
                    if current.isPaused, let stop = current.control?["stop_status"].string { LabeledContent("停止结果", value: SummonFormat.status(stop)) }
                    Button(current.isPaused ? "恢复 Bot" : "暂停 Bot") {
                        run {
                            self.current = try await store.updateBot(current, changes: ["enabled": .bool(current.isPaused)])
                        }
                    }.disabled(!canEdit)
                }
            }
            if access["revision"].int != nil {
                Section("资源权限") {
                    DisclosureGroup("模型连接") {
                        ForEach(models, id: \.prettyPrinted) { model in
                            Toggle(model["name"].string ?? model["id"].stringValue,
                                   isOn: selection(model["id"].stringValue, in: $selectedModels))
                        }
                        ForEach(hiddenGrants("model_ids", in: models), id: \.self) { id in
                            Toggle(id + " · 现有授权", isOn: selection(id, in: $selectedModels))
                        }
                    }
                    DisclosureGroup("执行目录") {
                        ForEach(workspaces, id: \.prettyPrinted) { item in
                            Toggle(item["name"].string ?? item["id"].stringValue,
                                   isOn: selection(item["id"].stringValue, in: $selectedWorkspaces))
                        }
                        ForEach(hiddenGrants("workspace_ids", in: workspaces), id: \.self) { id in
                            Toggle(id + " · 现有授权", isOn: selection(id, in: $selectedWorkspaces))
                        }
                    }
                    Button("保存资源权限") { run { try await saveAccess() } }.disabled(!store.protocolReady || busy)
                }
            }
            Section("资料与会话") {
                NavigationLink("私有资料") { SummonObjectList(section: .files, space: SummonReference(kind: "bot", id: botID)) }
                NavigationLink("内部对话和执行会话") { SummonObjectList(section: .executions, space: SummonReference(kind: "bot", id: botID)) }
                NavigationLink("订阅与提醒") { SummonObjectList(section: .wakeups, space: SummonReference(kind: "bot", id: botID)) }
            }
            if let items = current?.memory_items, !items.isEmpty {
                Section("长期记忆与约定（\(items.count)）") {
                    ForEach(items, id: \.prettyPrinted) { item in
                        VStack(alignment: .leading, spacing: 4) {
                            let scopes = (item["applies_to"].array ?? []).map { s -> String in
                                s["kind"].string == "bot" ? "全群通用" : "仅限群 \(String(s["id"].stringValue.prefix(8)))"
                            }.joined(separator: " · ")
                            Text("\(item["item_id"].stringValue) · v\(item["revision"].int ?? 1)（\(scopes.isEmpty ? "默认范围" : scopes)）")
                                .summonFont(.subheadline).bold()
                            if let note = item["note"].string, !note.isEmpty {
                                Text(note).summonFont(.caption)
                            }
                            let deprecated = [item["supersedes"].string, item["deprecated_note"].string].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                            if !deprecated.isEmpty {
                                Text("失效/退役：\(deprecated)").summonFont(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            if let error { InlineError(message: error) }
        }
        .navigationTitle(bot?.name ?? "Bot")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: store.protocolReady) {
            if let bot, current == nil { populate(bot) }
            if store.protocolReady {
                do { try await reload() } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
            }
        }
        .onChange(of: photo) { _, item in if let item { run { try await loadAvatar(item) } } }
    }

    private func selection(_ id: String, in values: Binding<Set<String>>) -> Binding<Bool> {
        Binding(get: { values.wrappedValue.contains(id) }, set: {
            if $0 { values.wrappedValue.insert(id) } else { values.wrappedValue.remove(id) }
        })
    }

    private func hiddenGrants(_ key: String, in records: [SummonJSONValue]) -> [String] {
        let visible = Set(records.compactMap { $0["id"].string })
        return (access[key].array ?? []).compactMap(\.string).filter { !visible.contains($0) }.sorted()
    }

    private func populate(_ value: SummonBot) {
        name = value.name; instructions = value.instructions ?? ""; avatar = value.resolvedAvatar
        modelConnection = value.model?["connection_id"].stringValue ?? ""
        modelName = value.model?["id"].stringValue ?? ""
        thinking = value.model?["thinking_level"].stringValue ?? ""
    }

    private func reload() async throws {
        async let latest = store.fetchBot(botID)
        async let policy = store.request(path: accessPath)
        async let catalog = store.request(path: "/api/model-settings")
        async let locations = store.list("/api/workspaces")
        if let latestPolicy = try? await policy {
            access = latestPolicy
            selectedModels = Set((access["model_ids"].array ?? []).compactMap(\.string))
            selectedWorkspaces = Set((access["workspace_ids"].array ?? []).compactMap(\.string))
        }
        if let configured = try? await catalog { models = configured["connections"].array ?? [] }
        if let directories = try? await locations { workspaces = directories }
        let value = try await latest
        if current == nil { populate(value) }
        current = value
    }

    private func saveBot() async throws {
        guard let current else { return }
        var changes: [String: SummonJSONValue] = ["name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)),
                                                 "instructions": .string(instructions)]
        let previous = current.model ?? .null
        let thinkingLevel = thinking.trimmingCharacters(in: .whitespacesAndNewlines)
        let modelID = modelName.trimmingCharacters(in: .whitespacesAndNewlines)
        if modelConnection != (previous["connection_id"].string ?? "") || modelID != (previous["id"].string ?? "") ||
            thinkingLevel != (previous["thinking_level"].string ?? "") {
            var binding: [String: SummonJSONValue] = ["connection_id": .string(modelConnection)]
            if !modelID.isEmpty { binding["id"] = .string(modelID) }
            if !thinkingLevel.isEmpty { binding["thinking_level"] = .string(thinkingLevel) }
            changes["model"] = modelConnection.isEmpty ? .null : .object(binding)
        }
        self.current = try await store.updateBot(current, changes: changes)
    }

    private func saveAccess() async throws {
        guard let revision = access["revision"].int else { return }
        access = try await store.request(path: accessPath, method: "PATCH", body: .object([
            "revision": .number(Double(revision)), "model_ids": .array(selectedModels.sorted().map(SummonJSONValue.string)),
            "workspace_ids": .array(selectedWorkspaces.sorted().map(SummonJSONValue.string))
        ]))
    }

    private func loadAvatar(_ item: PhotosPickerItem) async throws {
        defer { photo = nil }
        guard let data = try await item.loadTransferable(type: Data.self), let image = UIImage(data: data) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let ratio = min(1, 256 / max(image.size.width, image.size.height))
        let size = CGSize(width: max(1, image.size.width * ratio), height: max(1, image.size.height * ratio))
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        guard let png = small.pngData(), png.base64EncodedString().count <= 390_000 else {
            throw SummonAPIError.http(0, "请使用较小的头像图片。")
        }
        avatar.image = "data:image/png;base64," + png.base64EncodedString()
    }

    private func run(_ operation: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true; error = nil
        Task {
            defer { busy = false }
            do { try await operation() }
            catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
    }
}

struct RoomWebhooksView: View {
    @Environment(SummonStore.self) private var store
    let roomID: String
    @State private var items: [SummonRoomWebhook] = []
    @State private var showCreate = false
    @State private var newName = ""
    @State private var newMode = "notify"
    @State private var newBotID = ""
    @State private var newPushApns = true
    @State private var newInstructions = ""
    @State private var editingItem: SummonRoomWebhook?
    @State private var editName = ""
    @State private var editMode = "notify"
    @State private var editBotID = ""
    @State private var editPushApns = true
    @State private var editInstructions = ""
    @State private var logsItem: SummonRoomWebhook?
    @State private var logs: [SummonWebhookLog] = []
    @State private var logsLoading = false
    @State private var createdToken: String?
    @State private var createdURL: String?
    @State private var createdCurl: String?
    @State private var createdBannerTitle = "新建成功（Token 仅显示一次）"
    @State private var notice: String?
    @State private var error: String?
    @State private var busy = false

    private var roomBots: [SummonBot] {
        store.room(id: roomID)?.members.compactMap { store.bot(id: $0) } ?? []
    }

    private func preferredURL(_ item: SummonRoomWebhook) -> String {
        item.preferredURL(fallbackBase: store.settings.baseURL)
    }

    private func sourceLabel(_ source: String?) -> String {
        switch source {
        case "hub": return "中枢直达"
        case "hub_replay": return "中枢补推"
        case "test": return "测试"
        default: return "本机直连"
        }
    }

    private func statusLabel(_ log: SummonWebhookLog) -> String {
        switch log.status {
        case "ok": return "成功"
        case "deduplicated": return "已去重"
        default: return "失败（\(log.error_code ?? "\(log.http_status ?? 0)")）"
        }
    }

    var body: some View {
        List {
            if let error { Section { InlineError(message: error) } }
            if let notice {
                Section {
                    Text(notice).summonFont(.caption).foregroundStyle(.secondary)
                }
            }
            if let token = createdToken, let url = createdURL {
                Section(createdBannerTitle) {
                    Text(url).summonFont(.caption).textSelection(.enabled)
                    Text(token).summonFont(.caption).textSelection(.enabled)
                    if let curl = createdCurl, !curl.isEmpty {
                        Text(curl).summonFont(.caption2).foregroundStyle(.secondary).textSelection(.enabled)
                    }
                    HStack(spacing: 16) {
                        Button("复制短链") { UIPasteboard.general.string = url; notice = "已复制短链地址" }
                        Button("复制 Token") { UIPasteboard.general.string = token; notice = "已复制 Token" }
                        Button("关闭", role: .cancel) { createdToken = nil; createdURL = nil; createdCurl = nil }
                    }
                }
            }
            Section("入站 Webhook（\(items.count)）") {
                if items.isEmpty {
                    Text("暂无外部入站 Webhook").foregroundStyle(.secondary)
                }
                ForEach(items) { item in
                    let url = preferredURL(item)
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(item.name).summonFont(.subheadline, weight: .semibold)
                            Spacer()
                            Text(item.mode == "event" ? "AI 事件" : "静默通知")
                                .summonFont(.caption2)
                                .foregroundStyle(.secondary)
                        }
                        Text("\(item.enabled ? "已启用" : "已停用") · 触发 \(item.trigger_count ?? 0) 次")
                            .summonFont(.caption2)
                            .foregroundStyle(.secondary)
                        Text(url)
                            .summonFont(.caption2)
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                            .lineLimit(2)
                        HStack(spacing: 12) {
                            Button(item.hub_url != nil ? "复制短链" : "复制地址") {
                                UIPasteboard.general.string = url
                                notice = "已复制钩子地址"
                            }
                            .summonFont(.caption)
                            Button("测试") {
                                guard !busy else { return }
                                busy = true
                                Task {
                                    defer { busy = false }
                                    do {
                                        let res = try await store.testRoomWebhook(roomID, webhookID: item.id)
                                        notice = res["mode"].string == "event" ? "已发送测试事件，等待 Bot 处理" : "已发送测试通知到本群"
                                        await reload()
                                    } catch { self.error = error.localizedDescription }
                                }
                            }
                            .summonFont(.caption)
                            Button("记录") {
                                logsItem = item
                                logs = []
                                logsLoading = true
                                Task {
                                    defer { logsLoading = false }
                                    do { logs = try await store.fetchRoomWebhookLogs(roomID, webhookID: item.id) }
                                    catch { self.error = error.localizedDescription }
                                }
                            }
                            .summonFont(.caption)
                            Button("编辑") {
                                editName = item.name
                                editMode = item.mode
                                editBotID = item.bot_id ?? ""
                                editPushApns = item.push_apns ?? true
                                editInstructions = item.instructions ?? ""
                                editingItem = item
                            }
                            .summonFont(.caption)
                        }
                        HStack(spacing: 14) {
                            Button("换 Token") {
                                guard !busy else { return }
                                busy = true
                                Task {
                                    defer { busy = false }
                                    do {
                                        let res = try await store.updateRoomWebhook(roomID, webhookID: item.id, rotate: true)
                                        createdBannerTitle = "Token 已轮换（仅显示一次）"
                                        createdToken = res["token"].string
                                        createdURL = res["hub_url"].string ?? url
                                        createdCurl = res["curl_example"].string
                                        await reload()
                                    } catch { self.error = error.localizedDescription }
                                }
                            }
                            .summonFont(.caption)
                            Button(item.enabled ? "停用" : "启用") {
                                Task {
                                    do { try await store.toggleRoomWebhook(roomID, webhookID: item.id, enabled: !item.enabled); await reload() }
                                    catch { self.error = error.localizedDescription }
                                }
                            }
                            .summonFont(.caption)
                            Button("删除", role: .destructive) {
                                Task {
                                    do { try await store.deleteRoomWebhook(roomID, webhookID: item.id); await reload() }
                                    catch { self.error = error.localizedDescription }
                                }
                            }
                            .summonFont(.caption)
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
        }
        .navigationTitle("入站 Webhook")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    newPushApns = true
                    showCreate = true
                } label: { Image(systemName: "plus") }
                    .disabled(!store.protocolReady)
            }
        }
        .task(id: store.protocolReady) { if store.protocolReady { await reload() } }
        .summonSheet(isPresented: $showCreate) {
            NavigationStack {
                Form {
                    TextField("名称（如 TeslaMate 行程入站）", text: $newName)
                    Picker("模式", selection: $newMode) {
                        Text("静默通知（notify）").tag("notify")
                        Text("AI 事件（event）").tag("event")
                    }
                    Picker("归属 / 处理 Bot", selection: $newBotID) {
                        Text("默认").tag("")
                        ForEach(roomBots) { bot in Text(bot.name).tag(bot.id) }
                    }
                    if newMode == "notify" {
                        Toggle("触发手机 APNs 推送", isOn: $newPushApns)
                    } else {
                        TextField("AI 处理说明（可选）", text: $newInstructions, axis: .vertical).lineLimit(2...5)
                    }
                }
                .scrollContentBackground(.hidden)
                .navigationTitle("新建 Webhook")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { showCreate = false } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("创建") {
                            guard !busy else { return }
                            busy = true
                            Task {
                                defer { busy = false }
                                do {
                                    let res = try await store.createRoomWebhook(roomID, name: newName.trimmingCharacters(in: .whitespacesAndNewlines), mode: newMode, botID: newBotID.isEmpty ? nil : newBotID, pushApns: newPushApns, instructions: newInstructions)
                                    createdBannerTitle = "新建成功（Token 仅显示一次）"
                                    createdToken = res["token"].string
                                    let fallbackPath = res["short_path"].string ?? res["ingest_path"].string ?? ""
                                    let base = store.settings.baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                                    createdURL = res["hub_url"].string ?? (base.isEmpty ? fallbackPath : base + fallbackPath)
                                    createdCurl = res["curl_example"].string
                                    newName = ""; newInstructions = ""; showCreate = false
                                    await reload()
                                } catch { self.error = error.localizedDescription }
                            }
                        }
                        .disabled(busy || newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }
        }
        .summonSheet(item: $editingItem) { item in
            NavigationStack {
                Form {
                    TextField("名称", text: $editName)
                    Picker("模式", selection: $editMode) {
                        Text("静默通知（notify）").tag("notify")
                        Text("AI 事件（event）").tag("event")
                    }
                    Picker("归属 / 处理 Bot", selection: $editBotID) {
                        Text("默认").tag("")
                        ForEach(roomBots) { bot in Text(bot.name).tag(bot.id) }
                    }
                    if editMode == "notify" {
                        Toggle("触发手机 APNs 推送", isOn: $editPushApns)
                    } else {
                        TextField("AI 处理说明（可选）", text: $editInstructions, axis: .vertical).lineLimit(2...5)
                    }
                }
                .scrollContentBackground(.hidden)
                .navigationTitle("编辑 Webhook")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { editingItem = nil } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("保存") {
                            guard !busy else { return }
                            busy = true
                            Task {
                                defer { busy = false }
                                do {
                                    _ = try await store.updateRoomWebhook(
                                        roomID,
                                        webhookID: item.id,
                                        name: editName.trimmingCharacters(in: .whitespacesAndNewlines),
                                        mode: editMode,
                                        botID: editBotID.isEmpty ? nil : editBotID,
                                        includeBotID: true,
                                        pushApns: editPushApns,
                                        instructions: editInstructions
                                    )
                                    editingItem = nil
                                    notice = "已保存 Webhook 配置"
                                    await reload()
                                } catch { self.error = error.localizedDescription }
                            }
                        }
                        .disabled(busy || editName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }
        }
        .summonSheet(item: $logsItem) { item in
            NavigationStack {
                List {
                    if logsLoading && logs.isEmpty {
                        ProgressView()
                    } else if logs.isEmpty {
                        Text("暂无触发记录").foregroundStyle(.secondary)
                    } else {
                        ForEach(logs) { log in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text("\(sourceLabel(log.source)) · \(statusLabel(log))")
                                        .summonFont(.caption, weight: .semibold)
                                    Spacer()
                                    if let at = log.at {
                                        Text(at).summonFont(.caption2).foregroundStyle(.secondary)
                                    }
                                }
                                if let queued = log.queued_at, !queued.isEmpty {
                                    Text("离线暂存于 \(queued)").summonFont(.caption2).foregroundStyle(.secondary)
                                }
                                if let errMsg = log.error_message, !errMsg.isEmpty {
                                    Text(errMsg).summonFont(.caption2).foregroundStyle(.red)
                                }
                                if let preview = log.preview, !preview.isEmpty {
                                    Text(preview).summonFont(.caption2).foregroundStyle(.secondary).lineLimit(3)
                                }
                            }
                            .padding(.vertical, 2)
                        }
                    }
                }
                .navigationTitle("触发记录 · \(item.name)")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("关闭") { logsItem = nil } }
                }
            }
        }
    }

    private func reload() async {
        do { items = try await store.fetchRoomWebhooks(roomID); error = nil }
        catch { self.error = error.localizedDescription }
    }
}

struct RoomDetailsView: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let roomID: String
    @State private var editing = false
    @State private var confirmsLeave = false
    @State private var deletingGroup = false
    @State private var leaving = false
    @State private var error: String?
    @State private var playbookExpanded = false
    @State private var playbookLoaded = false
    @State private var playbookSaving = false
    @State private var playbookText = ""
    @State private var playbookSavedText = ""
    @State private var playbookMtimeMs: Double?
    @State private var playbookUpdatedAt: String?
    @State private var playbookEntryCount = 0
    @State private var playbookNotice: String?
    @State private var playbookError: String?

    private var room: SummonRoom? { store.room(id: roomID) }
    private var playbookPath: String { "/api/rooms/\(SummonAPIClient.component(roomID))/memory" }
    private var playbookRevisionToken: Int {
        (store.roomMemoryRevisions[roomID] ?? 0) + (store.roomMemoryRevisions[""] ?? 0)
    }
    private var directBot: SummonBot? {
        guard let room, !room.isGroup else { return nil }
        return room.members.compactMap { store.bot(id: $0) }.first
    }
    private var canEdit: Bool {
        guard let room else { return false }
        return store.protocolReady && room.revision != nil
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 22) {
                if let room {
                    let roomRef = SummonReference(kind: "room", id: roomID)
                    // Hero
                    VStack(spacing: 12) {
                        if let bot = directBot {
                            MemberAvatar(bot: bot, size: 88, motion: store.botMotion(for: bot.id, in: roomID), animated: true)
                        } else {
                            RoomAvatar(room: room, size: 92, workingBotIDs: store.workingBotIDsForRoom(roomID), animated: !room.isArchived)
                        }
                        VStack(spacing: 4) {
                            Text(room.name)
                                .summonFont(.title2, weight: .semibold)
                                .multilineTextAlignment(.center)
                            Text(room.isHub ? "日常问答 · 动态卡片 · 定时提醒" : (room.isGroup ? "\(room.members.count) 位成员" : (directBot?.isPaused == true ? "已暂停" : "私聊 · 启用")))
                                .summonFont(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 8)

                    if room.isHub {
                        let reminders = store.summonDetail["upcoming_reminders"].array ?? []
                        let prefs = store.summonDetail["surface_preferences"].array?.compactMap(\.string) ?? []
                        VStack(alignment: .leading, spacing: 10) {
                            HStack {
                                Text("待触发提醒（\(reminders.count)）")
                                    .summonFont(.footnote, weight: .semibold)
                                    .foregroundStyle(.secondary)
                                Spacer()
                                NavigationLink("管理") {
                                    SummonObjectList(section: .wakeups, space: roomRef)
                                }
                                .summonFont(.caption)
                            }
                            if reminders.isEmpty {
                                Text("暂无待触发提醒。平时直接说“几天后提醒我…”即可。")
                                    .summonFont(.footnote)
                                    .foregroundStyle(.tertiary)
                                    .padding(12)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                            } else {
                                VStack(spacing: 8) {
                                    ForEach(Array(reminders.enumerated()), id: \.offset) { _, item in
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(item["note"].string?.isEmpty == false ? item["note"].stringValue : "定时提醒")
                                                .summonFont(.subheadline, weight: .medium)
                                            Text(SummonFormat.time(item["at"].string))
                                                .summonFont(.caption)
                                                .foregroundStyle(.secondary)
                                        }
                                        .padding(10)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                                    }
                                }
                            }
                        }

                        VStack(alignment: .leading, spacing: 10) {
                            Text("已记住的上浮偏好")
                                .summonFont(.footnote, weight: .semibold)
                                .foregroundStyle(.secondary)
                            if prefs.isEmpty {
                                Text("暂无记录。对任意通知卡点「少推这类」或在对话里交代，系统会自动记住。")
                                    .summonFont(.footnote)
                                    .foregroundStyle(.tertiary)
                                    .padding(12)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                            } else {
                                VStack(spacing: 8) {
                                    ForEach(prefs, id: \.self) { rule in
                                        HStack(spacing: 8) {
                                            Text(rule)
                                                .summonFont(.footnote)
                                                .foregroundStyle(.primary)
                                            Spacer(minLength: 6)
                                            Button {
                                                Task {
                                                    do { try await store.removeSurfacePreference(rule) }
                                                    catch { self.error = error.localizedDescription }
                                                }
                                            } label: {
                                                Image(systemName: "xmark.circle.fill")
                                                    .foregroundStyle(.secondary)
                                            }
                                            .buttonStyle(.plain)
                                        }
                                        .padding(10)
                                        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                                    }
                                }
                            }
                        }
                        .task(id: roomID) {
                            _ = try? await store.loadSummonDetail()
                        }
                    }

                    // Quick action tiles
                    HStack(spacing: 10) {
                        if let bot = directBot {
                            quickActionTile("Bot 设置", symbol: "slider.horizontal.3") {
                                BotDetailsView(botID: bot.id)
                            }
                        }
                        quickActionTile(room.isGroup ? "群资料" : "资料", symbol: "folder") {
                            SummonObjectList(section: .files, space: roomRef)
                        }
                        quickActionTile("提醒", symbol: "clock") {
                            SummonObjectList(section: .wakeups, space: roomRef)
                        }
                        quickActionTile("执行", symbol: "terminal") {
                            SummonObjectList(section: .executions, space: roomRef)
                        }
                        quickActionTile("Webhook", symbol: "bolt.horizontal") {
                            RoomWebhooksView(roomID: roomID)
                        }
                    }

                    // Visual member avatar grid (group chats only — 1-on-1 already shows hero + Bot 设置)
                    if room.isGroup || directBot == nil {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack {
                                Text("成员")
                                    .summonFont(.footnote, weight: .semibold)
                                    .foregroundStyle(.secondary)
                                Spacer()
                                Text("\(room.members.count)")
                                    .summonFont(.caption)
                                    .foregroundStyle(.tertiary)
                            }
                            .padding(.horizontal, 6)

                            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12), count: 4), spacing: 16) {
                                ForEach(room.members, id: \.self) { id in
                                    memberTile(id: id)
                                }
                                if canEdit {
                                    Button { editing = true } label: {
                                        VStack(spacing: 7) {
                                            ZStack {
                                                Circle()
                                                    .fill(SummonTheme.surface)
                                                    .frame(width: 48, height: 48)
                                                Circle()
                                                    .strokeBorder(SummonTheme.hairline, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
                                                    .frame(width: 48, height: 48)
                                                Image(systemName: "plus")
                                                    .font(.system(size: 18, weight: .medium))
                                                    .foregroundStyle(.secondary)
                                            }
                                            Text("管理")
                                                .summonFont(.caption2)
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                        .frame(maxWidth: .infinity)
                                    }
                                    .buttonStyle(SummonPressStyle(compact: true))
                                }
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 16)
                            .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 22))
                            .overlay { RoundedRectangle(cornerRadius: 22).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
                        }
                    }

                    // Project Playbook ("项目活规矩") for regular project group rooms
                    if room.isProjectPlaybookRoom {
                        projectPlaybookCard
                    }

                    // Pinned items — only displayed when pins actually exist
                    let pins = room.pins ?? []
                    if !pins.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack {
                                Text("置顶")
                                    .summonFont(.footnote, weight: .semibold)
                                    .foregroundStyle(.secondary)
                                Spacer()
                                Text("\(pins.count)")
                                    .summonFont(.caption)
                                    .foregroundStyle(.tertiary)
                            }
                            .padding(.horizontal, 6)

                            VStack(spacing: 0) {
                                ForEach(Array(pins.enumerated()), id: \.element) { index, ref in
                                    HStack(spacing: 10) {
                                        NavigationLink { SummonReferenceView(ref: ref) } label: {
                                            HStack(spacing: 10) {
                                                Image(systemName: "pin.fill")
                                                    .font(.system(size: 12))
                                                    .foregroundStyle(SummonTheme.ok)
                                                Text(store.label(ref))
                                                    .summonFont(.subheadline)
                                                    .foregroundStyle(.primary)
                                                    .lineLimit(1)
                                                Spacer()
                                            }
                                            .contentShape(Rectangle())
                                        }
                                        .buttonStyle(.plain)

                                        Button {
                                            Task {
                                                do { try await store.setPin(ref, in: room, remove: true) }
                                                catch { self.error = error.localizedDescription }
                                            }
                                        } label: {
                                            Image(systemName: "xmark.circle.fill")
                                                .font(.system(size: 16))
                                                .foregroundStyle(.tertiary)
                                        }
                                        .buttonStyle(.plain)
                                        .disabled(!store.protocolReady)
                                        .accessibilityLabel("取消置顶")
                                    }
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 12)
                                    if index < pins.count - 1 {
                                        Rectangle()
                                            .fill(SummonTheme.hairline)
                                            .frame(height: 0.6)
                                            .padding(.leading, 36)
                                    }
                                }
                            }
                            .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 20))
                            .overlay { RoundedRectangle(cornerRadius: 20).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
                        }
                    }

                    if let error { InlineError(message: error) }

                    if room.archivable == true && room.isArchived {
                        Button {
                            guard !leaving else { return }
                            leaving = true
                            Task {
                                defer { leaving = false }
                                do {
                                    try await store.restoreRoom(room)
                                    dismiss()
                                }
                                catch { self.error = error.localizedDescription }
                            }
                        } label: {
                            Text("移出归档")
                                .summonFont(.subheadline, weight: .medium)
                                .foregroundStyle(.primary)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 14)
                                .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 16))
                                .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
                        }
                        .buttonStyle(SummonPressStyle())
                        .disabled(!canEdit || leaving)
                        .padding(.top, 6)
                    }

                    // Destructive leave button
                    if room.isGroup && room.members.contains("user") {
                        Button { deletingGroup = false; confirmsLeave = true } label: {
                            Text("退出群聊")
                                .summonFont(.subheadline, weight: .medium)
                                .foregroundStyle(.red)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 14)
                                .background(Color.red.opacity(0.09), in: RoundedRectangle(cornerRadius: 16))
                        }
                        .buttonStyle(SummonPressStyle())
                        .disabled(!canEdit || leaving)
                        .padding(.top, 6)
                    }
                    if room.deletable == true {
                        Button("删除群聊", role: .destructive) { deletingGroup = true; confirmsLeave = true }
                            .disabled(!canEdit || leaving)
                    }
                }
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 28)
        }
        .background(SummonTheme.background)
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("关闭", systemImage: "xmark") { dismiss() }
                    .labelStyle(.iconOnly)
            }
            if canEdit {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("编辑") { editing = true }
                }
            }
        }
        .summonSheet(isPresented: $editing) { if let room { RoomEditView(room: room) } }
        .task(id: "\(roomID):\(store.protocolReady)") {
            guard store.protocolReady, room?.isProjectPlaybookRoom == true else { return }
            await loadPlaybook(silent: true, preserveDirty: false)
        }
        .onChange(of: playbookRevisionToken) { _, _ in
            guard store.protocolReady, room?.isProjectPlaybookRoom == true else { return }
            Task { await loadPlaybook(silent: true, preserveDirty: true) }
        }
        .confirmationDialog(deletingGroup ? "删除后，所有成员都无法再打开这个群聊。" : "退出群聊？", isPresented: $confirmsLeave, titleVisibility: .visible) {
            Button(deletingGroup ? "删除群聊" : "退出群聊", role: .destructive) {
                guard let room, !leaving else { return }
                leaving = true
                Task {
                    defer { leaving = false }
                    do {
                        if deletingGroup { try await store.deleteGroup(room) }
                        else { try await store.leaveRoom(room) }
                        dismiss()
                    }
                    catch { self.error = error.localizedDescription }
                }
            }
        }
    }

    private var projectPlaybookCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    withAnimation(.easeInOut(duration: 0.18)) { playbookExpanded.toggle() }
                    if playbookExpanded && !playbookLoaded && store.protocolReady {
                        Task { await loadPlaybook(silent: true, preserveDirty: true) }
                    }
                } label: {
                    HStack(spacing: 8) {
                        Text("项目活规矩")
                            .summonFont(.subheadline, weight: .semibold)
                            .foregroundStyle(.primary)
                        Spacer()
                        Text(playbookLoaded ? (playbookEntryCount > 0 ? "\(playbookEntryCount) 条" : "未记录") : "读取中…")
                            .summonFont(.caption)
                            .foregroundStyle(.secondary)
                        Image(systemName: playbookExpanded ? "chevron.down" : "chevron.right")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.tertiary)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if playbookExpanded {
                    Rectangle()
                        .fill(SummonTheme.hairline)
                        .frame(height: 0.6)
                        .padding(.horizontal, 14)

                    VStack(alignment: .leading, spacing: 10) {
                        Text("仅本群与工作引擎共读（线上基线、生效口径、探针避坑），随时可手改，后台做梦不会覆盖你的最新手改。")
                            .summonFont(.caption)
                            .foregroundStyle(.secondary)

                        ZStack(alignment: .topLeading) {
                            if playbookText.isEmpty {
                                Text("## 项目基线与现状\n- [topic] 线上版本、部署路径或架构锚点\n\n## 实操避坑与探针口径\n- [topic] 节点真名、固定探针号或避坑要点")
                                    .summonFont(.footnote)
                                    .foregroundStyle(.tertiary)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 10)
                                    .allowsHitTesting(false)
                            }
                            TextEditor(text: $playbookText)
                                .scrollContentBackground(.hidden)
                                .summonFont(.footnote)
                                .frame(minHeight: 150)
                                .padding(6)
                                .disabled(!playbookLoaded || playbookSaving)
                        }
                        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                        .overlay { RoundedRectangle(cornerRadius: 12).stroke(SummonTheme.hairline, lineWidth: 0.7) }

                        HStack(alignment: .center, spacing: 8) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(playbookMetaText)
                                    .summonFont(.caption2)
                                    .foregroundStyle(.secondary)
                                Text("\(playbookText.count) / 8000 字")
                                    .summonFont(.caption2)
                                    .foregroundStyle(playbookText.count > 8000 ? SummonTheme.warn : .secondary)
                            }
                            Spacer(minLength: 8)
                            Button {
                                savePlaybook()
                            } label: {
                                Text(playbookSaving ? "保存中…" : "保存活规矩")
                                    .summonFont(.caption, weight: .semibold)
                                    .foregroundStyle(SummonTheme.userBubbleText)
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 8)
                                    .background(SummonTheme.userBubble, in: Capsule())
                            }
                            .buttonStyle(SummonPressStyle(compact: true))
                            .disabled(!store.protocolReady || !playbookLoaded || playbookSaving)
                            .opacity(!store.protocolReady || !playbookLoaded || playbookSaving ? 0.5 : 1)
                        }

                        if let playbookNotice {
                            Text(playbookNotice)
                                .summonFont(.caption)
                                .foregroundStyle(SummonTheme.ok)
                        }
                        if let playbookError {
                            InlineError(message: playbookError)
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                }
            }
            .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 22))
            .overlay { RoundedRectangle(cornerRadius: 22).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
        }
    }

    private var playbookMetaText: String {
        guard playbookLoaded else { return "正在读取…" }
        if let updated = playbookUpdatedAt, !updated.isEmpty {
            return "最近更新：\(SummonFormat.time(updated))"
        }
        return "尚未记录（群内成员调用 record_memory 或后台沉淀会自动写入）"
    }

    private func applyPlaybookResponse(_ res: SummonJSONValue, preserveDirty: Bool) {
        let serverContent = res["content"].stringValue
        let dirty = playbookLoaded && playbookText != playbookSavedText
        if preserveDirty && dirty {
            return
        }
        playbookMtimeMs = res["mtime_ms"].double ?? 0
        playbookUpdatedAt = res["updated_at"].string
        playbookEntryCount = res["entry_count"].int ?? 0
        playbookSavedText = serverContent
        playbookText = serverContent
        playbookLoaded = true
    }

    private func loadPlaybook(silent: Bool, preserveDirty: Bool) async {
        do {
            let res = try await store.request(path: playbookPath)
            applyPlaybookResponse(res, preserveDirty: preserveDirty)
            if !silent { playbookError = nil }
        } catch {
            if !Task.isCancelled && !silent {
                playbookError = error.localizedDescription
            }
        }
    }

    private func savePlaybook() {
        guard store.protocolReady, playbookLoaded, !playbookSaving else { return }
        playbookSaving = true
        playbookError = nil
        playbookNotice = nil
        let payloadText = playbookText
        let expected = playbookMtimeMs
        Task {
            defer { playbookSaving = false }
            do {
                var body: [String: SummonJSONValue] = ["content": .string(payloadText)]
                if let expected { body["expected_mtime_ms"] = .number(expected) }
                let saved = try await store.request(path: playbookPath, method: "PUT", body: .object(body))
                applyPlaybookResponse(saved, preserveDirty: false)
                playbookNotice = playbookText.isEmpty ? "项目活规矩已清空" : "项目活规矩已保存（本群与工作引擎同步生效）"
            } catch {
                if !Task.isCancelled {
                    playbookError = error.localizedDescription
                    if case SummonAPIError.http(409, _, _) = error {
                        await loadPlaybook(silent: true, preserveDirty: false)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func memberTile(id: String) -> some View {
        if id == "user" {
            VStack(spacing: 7) {
                OwnerAvatarView(
                    name: store.userAvatarFallbackName,
                    signedIn: store.hasOwnerIdentity,
                    size: 48,
                    avatarPath: store.userProfile?.normalizedAvatarPath
                )
                    .overlay { Circle().strokeBorder(SummonTheme.bubbleStroke, lineWidth: 0.8) }
                Text(store.name(for: id))
                    .summonFont(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
        } else if let bot = store.bot(id: id) {
            NavigationLink { BotDetailsView(botID: id) } label: {
                VStack(spacing: 7) {
                    MemberAvatar(bot: bot, size: 48, motion: store.botMotion(for: bot.id, in: roomID), animated: !bot.isPaused)
                        .opacity(bot.isPaused ? 0.45 : 1)
                    Text(bot.name)
                        .summonFont(.caption2, weight: .medium)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(SummonPressStyle(compact: true))
        } else {
            VStack(spacing: 7) {
                Circle()
                    .fill(SummonTheme.surface)
                    .frame(width: 48, height: 48)
                    .overlay {
                        Text(String(store.name(for: id).prefix(1)))
                            .summonFont(.subheadline, weight: .medium)
                            .foregroundStyle(.secondary)
                    }
                Text(store.name(for: id))
                    .summonFont(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
        }
    }

    private func quickActionTile<Destination: View>(_ title: String, symbol: String, @ViewBuilder destination: () -> Destination) -> some View {
        NavigationLink(destination: destination) {
            VStack(spacing: 7) {
                Image(systemName: symbol)
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(.primary)
                Text(title)
                    .summonFont(.caption, weight: .medium)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)
            .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 18))
            .overlay { RoundedRectangle(cornerRadius: 18).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
        }
        .buttonStyle(SummonPressStyle(compact: true))
    }
}

private struct RoomEditView: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let room: SummonRoom
    @State private var name = ""
    @State private var members: Set<String> = []
    @State private var initiativePolicy = "important_only"
    @State private var roomPresentation = "work"
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                TextField("名称", text: $name)
                Section("主动探索与提醒策略") {
                    Picker("探索策略", selection: $initiativePolicy) {
                        Text("重要变化（默认）").tag("important_only")
                        Text("自然间隙提醒").tag("ambient")
                        Text("关闭探索与提醒").tag("off")
                    }
                }
                Section("界面展示方式") {
                    Picker("展示方式", selection: $roomPresentation) {
                        Text("工作模式（显示任务栏）").tag("work")
                        Text("随身陪伴（折叠任务栏）").tag("companion")
                    }
                }
                Section("成员") {
                    ForEach(store.bots) { bot in
                        Toggle(isOn: Binding(get: { members.contains(bot.id) }, set: {
                            if $0 { members.insert(bot.id) } else { members.remove(bot.id) }
                        })) {
                            Label { Text(bot.name) } icon: { MemberAvatar(bot: bot, size: 30) }
                        }
                    }
                }
                if let error { InlineError(message: error) }
            }
            .navigationTitle("编辑会话")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        busy = true
                        Task {
                            defer { busy = false }
                            do {
                                try await store.updateRoom(
                                    room,
                                    name: name,
                                    members: members.sorted(),
                                    initiativePolicy: initiativePolicy,
                                    roomPresentation: roomPresentation
                                )
                                dismiss()
                            }
                            catch { self.error = error.localizedDescription }
                        }
                    }.disabled(busy || !store.protocolReady)
                }
            }
            .onAppear {
                name = room.name
                members = Set(room.members)
                initiativePolicy = room.resolvedInitiativePolicy
                roomPresentation = room.resolvedRoomPresentation
            }
        }
    }
}

struct FieldOverviewSheetView: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    var embedded = false
    var onOpenRoom: ((String) -> Void)? = nil
    @State private var loading = false
    @State private var busyID: String?
    @State private var error: String?

    private var overview: SummonJSONValue { store.fieldOverview }
    private var tensions: [SummonJSONValue] { overview["tensions"].array ?? [] }
    private var mandates: [SummonJSONValue] { overview["mandates"].array ?? [] }
    private var ideas: [SummonJSONValue] { overview["ideas"].array ?? [] }
    private var pulse: [SummonJSONValue] { overview["recent_pulse"].array ?? [] }
    private var wakeStats: SummonJSONValue { overview["wake_stats"] }
    private var proactive: SummonJSONValue {
        overview["proactive_settings"].object != nil ? overview["proactive_settings"] : store.proactiveSettings
    }
    private var implicitEnabled: Bool { proactive["implicit_proactive_enabled"].bool != false }
    private var l4ShadowEnabled: Bool { proactive["l4_shadow_enabled"].bool == true }
    private var quietEnabled: Bool { proactive["quiet_hours"]["enabled"].bool != false }
    private var quietStart: String { proactive["quiet_hours"]["start"].string ?? "23:00" }
    private var quietEnd: String { proactive["quiet_hours"]["end"].string ?? "08:00" }

    private func tensionTypeTitle(_ value: String) -> String {
        switch value {
        case "cognitive": return "认知"
        case "action": return "动作"
        case "interaction": return "交互"
        default: return ""
        }
    }

    private func mandateStatusTitle(_ value: String) -> String {
        switch value {
        case "draft": return "待确认"
        case "active": return "生效中"
        case "paused": return "已暂停"
        case "revoked": return "已撤销"
        case "expired": return "已过期"
        default: return value.isEmpty ? "未知" : value
        }
    }

    private func domainTitle(_ domain: String) -> String {
        switch domain {
        case "external.watch": return "外部追踪"
        case "capability": return "能力与引擎"
        case "team.reflect": return "团队复盘"
        case "personal.rhythm": return "个人节奏"
        case "host.onboarding": return "初始配置"
        case "room.work": return "群内协作"
        default: return domain.isEmpty ? "事项" : domain
        }
    }

    var body: some View {
        Group {
            if embedded {
                contentList
            } else {
                NavigationStack { contentList }
            }
        }
    }

    private var contentList: some View {
            List {
                if let error {
                    Section { InlineError(message: error) }
                }
                Section("自主运行与勿扰控制") {
                    HStack {
                        Text("近 1 小时轻瞄")
                        Spacer()
                        Text("\(wakeStats["glances_last_hour"].int ?? 0) 次").foregroundStyle(.secondary)
                    }
                    HStack {
                        Text("后台私有处理")
                        Spacer()
                        Text("\(wakeStats["private_mains_last_hour"].int ?? 0) 次").foregroundStyle(.secondary)
                    }
                    HStack {
                        Text("熔断保护")
                        Spacer()
                        Text(wakeStats["tripped"].bool == true ? "冷却中" : "正常")
                            .foregroundStyle(wakeStats["tripped"].bool == true ? .orange : .secondary)
                    }
                    Toggle("允许后台隐式主动提醒", isOn: Binding(
                        get: { implicitEnabled },
                        set: { value in
                            Task {
                                do { try await store.updateProactiveSettings(["implicit_proactive_enabled": .bool(value)]) }
                                catch { self.error = error.localizedDescription }
                            }
                        }
                    ))
                    Toggle("L4 影子评估（仅记录不触发）", isOn: Binding(
                        get: { l4ShadowEnabled },
                        set: { value in
                            Task {
                                do { try await store.updateProactiveSettings(["l4_shadow_enabled": .bool(value)]) }
                                catch { self.error = error.localizedDescription }
                            }
                        }
                    ))
                    Toggle("全局勿扰（\(quietStart)–\(quietEnd)）", isOn: Binding(
                        get: { quietEnabled },
                        set: { value in
                            Task {
                                do {
                                    try await store.updateProactiveSettings([
                                        "quiet_hours": .object([
                                            "enabled": .bool(value),
                                            "start": .string(quietStart),
                                            "end": .string(quietEnd),
                                        ])
                                    ])
                                } catch { self.error = error.localizedDescription }
                            }
                        }
                    ))
                }

                Section("正在留心的事项（\(tensions.count)）") {
                    if tensions.isEmpty {
                        Text(loading ? "正在读取…" : "当前没有在盯的后台事项，系统保持零定时静默待命。")
                            .foregroundStyle(.secondary)
                            .summonFont(.footnote)
                    } else {
                        ForEach(Array(tensions.enumerated()), id: \.offset) { _, item in
                            let id = item["id"].string ?? ""
                            let rev = item["revision"].int
                            let domain = item["domain"].string ?? ""
                            let typeTag = tensionTypeTitle(item["tension_type"].string ?? "")
                            let subject = item["subject"].string ?? ""
                            let summary = item["summary"].string ?? ""
                            let roomID = item["room_id"].string
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(typeTag.isEmpty ? domainTitle(domain) : "\(domainTitle(domain)) · \(typeTag)")
                                        .summonFont(.caption, weight: .semibold)
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 2)
                                        .background(Color.accentColor.opacity(0.12), in: Capsule())
                                    if !subject.isEmpty {
                                        Text(subject).summonFont(.caption2).foregroundStyle(.secondary).lineLimit(1)
                                    }
                                    Spacer()
                                    Button("不再盯") {
                                        busyID = id
                                        Task {
                                            defer { busyID = nil }
                                            do { try await store.dismissFieldTension(id: id, revision: rev) }
                                            catch { self.error = error.localizedDescription }
                                        }
                                    }
                                    .buttonStyle(.bordered)
                                    .controlSize(.mini)
                                    .disabled(busyID == id)
                                }
                                Text(summary).summonFont(.subheadline)
                                if let roomID, let room = store.room(id: roomID), let onOpenRoom {
                                    Button("群：\(room.name)") {
                                        dismiss()
                                        onOpenRoom(roomID)
                                    }
                                    .summonFont(.caption)
                                }
                            }
                            .padding(.vertical, 4)
                        }
                    }
                }

                Section("常驻自主授权 · Mandates（\(mandates.count)）") {
                    if mandates.isEmpty {
                        Text("暂无常驻自主授权。")
                            .foregroundStyle(.secondary)
                            .summonFont(.footnote)
                    } else {
                        ForEach(Array(mandates.enumerated()), id: \.offset) { _, item in
                            let id = item["id"].string ?? ""
                            let version = item["version"].int
                            let status = item["status"].string ?? ""
                            let title = item["title"].string ?? id
                            let summary = item["goal_summary"].string ?? item["scope_summary"].string ?? ""
                            let runs = item["usage_ledger"]["total_runs"].int ?? 0
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(title).summonFont(.subheadline, weight: .semibold)
                                    Spacer()
                                    Text("\(mandateStatusTitle(status)) · v\(version ?? 1)")
                                        .summonFont(.caption2)
                                        .foregroundStyle(.secondary)
                                }
                                if !summary.isEmpty {
                                    Text(summary).summonFont(.footnote).foregroundStyle(.secondary)
                                }
                                Text("已执行 \(runs) 次").summonFont(.caption2).foregroundStyle(.secondary)
                                HStack(spacing: 8) {
                                    if status == "draft" {
                                        Button("确认授权") {
                                            busyID = id
                                            Task {
                                                defer { busyID = nil }
                                                do {
                                                    try await store.actOnMandate(id, action: "confirm", version: version)
                                                    _ = try await store.loadFieldOverview()
                                                } catch { self.error = error.localizedDescription }
                                            }
                                        }
                                        .buttonStyle(.borderedProminent)
                                        .controlSize(.small)
                                        .disabled(busyID == id)
                                    }
                                    if status == "active" {
                                        Button("暂停") {
                                            busyID = id
                                            Task {
                                                defer { busyID = nil }
                                                do {
                                                    try await store.actOnMandate(id, action: "pause", version: version)
                                                    _ = try await store.loadFieldOverview()
                                                } catch { self.error = error.localizedDescription }
                                            }
                                        }
                                        .buttonStyle(.bordered)
                                        .controlSize(.small)
                                        .disabled(busyID == id)
                                    }
                                    if status == "paused" {
                                        Button("恢复") {
                                            busyID = id
                                            Task {
                                                defer { busyID = nil }
                                                do {
                                                    try await store.actOnMandate(id, action: "resume", version: version)
                                                    _ = try await store.loadFieldOverview()
                                                } catch { self.error = error.localizedDescription }
                                            }
                                        }
                                        .buttonStyle(.borderedProminent)
                                        .controlSize(.small)
                                        .disabled(busyID == id)
                                    }
                                    if status == "draft" || status == "active" || status == "paused" {
                                        Button("撤销", role: .destructive) {
                                            busyID = id
                                            Task {
                                                defer { busyID = nil }
                                                do {
                                                    try await store.actOnMandate(id, action: "revoke", version: version)
                                                    _ = try await store.loadFieldOverview()
                                                } catch { self.error = error.localizedDescription }
                                            }
                                        }
                                        .buttonStyle(.bordered)
                                        .controlSize(.small)
                                        .disabled(busyID == id)
                                    }
                                }
                            }
                            .padding(.vertical, 4)
                        }
                    }
                }

                Section("后台建议 · Ideas（\(ideas.count)）") {
                    if ideas.isEmpty {
                        Text("暂无新的后台改进建议。")
                            .foregroundStyle(.secondary)
                            .summonFont(.footnote)
                    } else {
                        ForEach(Array(ideas.enumerated()), id: \.offset) { _, item in
                            let id = item["id"].string ?? ""
                            let title = item["title"].string ?? "协作建议"
                            let summary = item["summary"].string ?? ""
                            let suggested = item["suggested_action"].string ?? ""
                            VStack(alignment: .leading, spacing: 6) {
                                Text(title).summonFont(.subheadline, weight: .semibold)
                                if !summary.isEmpty { Text(summary).summonFont(.footnote).foregroundStyle(.secondary) }
                                if !suggested.isEmpty { Text("建议动作：\(suggested)").summonFont(.caption).foregroundStyle(.secondary) }
                                HStack(spacing: 8) {
                                    Button("采纳并执行") {
                                        busyID = id
                                        Task {
                                            defer { busyID = nil }
                                            do {
                                                let roomID = try await store.actOnFieldIdea(id: id, action: "adopt")
                                                if let roomID, let onOpenRoom {
                                                    dismiss()
                                                    onOpenRoom(roomID)
                                                }
                                            } catch { self.error = error.localizedDescription }
                                        }
                                    }
                                    .buttonStyle(.borderedProminent)
                                    .controlSize(.small)
                                    .disabled(busyID == id)

                                    Button("稍后") {
                                        busyID = id
                                        Task {
                                            defer { busyID = nil }
                                            do { _ = try await store.actOnFieldIdea(id: id, action: "snooze") }
                                            catch { self.error = error.localizedDescription }
                                        }
                                    }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                    .disabled(busyID == id)

                                    Button("忽略") {
                                        busyID = id
                                        Task {
                                            defer { busyID = nil }
                                            do { _ = try await store.actOnFieldIdea(id: id, action: "dismiss") }
                                            catch { self.error = error.localizedDescription }
                                        }
                                    }
                                    .controlSize(.small)
                                    .foregroundStyle(.secondary)
                                    .disabled(busyID == id)
                                }
                                .padding(.top, 2)
                            }
                            .padding(.vertical, 4)
                        }
                    }
                }

                if !pulse.isEmpty {
                    Section("脱敏跨群状态信号") {
                        ForEach(Array(pulse.enumerated()), id: \.offset) { _, item in
                            Text(item["summary"].string ?? item["tag"].string ?? "")
                                .summonFont(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .navigationTitle("后台运行诊断")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !embedded {
                    ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await reload() }
                    } label: { Image(systemName: "arrow.clockwise") }
                    .disabled(loading)
                }
            }
            .task { await reload() }
    }

    private func reload() async {
        loading = true
        defer { loading = false }
        do {
            _ = try await store.loadFieldOverview()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}
