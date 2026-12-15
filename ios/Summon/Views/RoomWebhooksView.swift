import SwiftUI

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
                    webhookRow(item)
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
            createWebhookSheet
        }
        .summonSheet(item: $editingItem) { item in
            editWebhookSheet(item)
        }
        .summonSheet(item: $logsItem) { item in
            deliveryLogSheet(item)
        }
    }

    @ViewBuilder
    private func webhookRow(_ item: SummonRoomWebhook) -> some View {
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
            webhookActions(item, url: url)
            webhookManagement(item, url: url)
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder
    private func webhookActions(_ item: SummonRoomWebhook, url: String) -> some View {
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
    }

    @ViewBuilder
    private func webhookManagement(_ item: SummonRoomWebhook, url: String) -> some View {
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

    @ViewBuilder
    private var createWebhookSheet: some View {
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

    @ViewBuilder
    private func editWebhookSheet(_ item: SummonRoomWebhook) -> some View {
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

    @ViewBuilder
    private func deliveryLogSheet(_ item: SummonRoomWebhook) -> some View {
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

    private func reload() async {
        do { items = try await store.fetchRoomWebhooks(roomID); error = nil }
        catch { self.error = error.localizedDescription }
    }
}
