import SwiftUI
import Foundation

enum ResourceSection: String, CaseIterable, Identifiable {
    case bots, executions, files, wakeups, connections
    var id: String { rawValue }
    var title: String {
        switch self {
        case .bots: "成员"
        case .executions: "执行会话"
        case .files: "资料"
        case .wakeups: "订阅与提醒"
        case .connections: "工作引擎与目录"
        }
    }
    var symbol: String {
        switch self {
        case .bots: "person.2"
        case .executions: "terminal"
        case .files: "folder"
        case .wakeups: "clock"
        case .connections: "puzzlepiece.extension"
        }
    }
    var endpoint: String { self == .connections ? "/api/engines" : "/api/\(rawValue)" }
}

struct SummonProtocolNotice: View {
    @Environment(SummonStore.self) private var store
    let notice: String
    let needsUpdate: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            InlineError(message: notice)
            HStack {
                Button("重新连接") { Task { await store.refresh() } }
                if needsUpdate, let url = URL(string: "https://testflight.apple.com/join/quWXakuV") {
                    Link("打开 TestFlight", destination: url)
                }
            }.summonFont(.caption)
        }.padding(.horizontal, 18).padding(.vertical, 5)
    }
}

struct SummonObjectList: View {
    @Environment(SummonStore.self) private var store
    let section: ResourceSection
    var space: SummonReference? = nil
    @State private var items: [SummonJSONValue] = []
    @State private var directories: [SummonJSONValue] = []
    @State private var loading = false
    @State private var error: String?
    @State private var editor: SummonEditorRoute?
    @State private var nextCursor: String?

    private var path: String {
        guard let space else { return section.endpoint }
        return section.endpoint + "?\(space.kind)=" + SummonAPIClient.component(space.id)
    }

    var body: some View {
        List {
            if let error { InlineError(message: error) }
            if loading && items.isEmpty { ProgressView() }
            resourceRows
            if items.isEmpty && !loading && section != .bots && section != .connections && section != .wakeups {
                Text("暂无记录").foregroundStyle(.secondary)
            }
        }
        .navigationTitle(section.title)
        .refreshable { await reload() }
        .task(id: store.protocolReady) { if store.protocolReady { await reload() } }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    switch section {
                    case .bots: Button("创建 Bot") { editor = .bot }
                    case .executions:
                        if space == nil { Button("打开执行会话") { editor = .execution } }
                    case .files: Button("新增资料") { editor = .file }
                    case .wakeups: Button("新增订阅或提醒") { editor = .wakeup(.null) }
                    case .connections:
                        Button("登记执行目录") { editor = .directory(.null) }
                    }
                    Button("刷新") { Task { await reload() } }
                } label: { Image(systemName: "ellipsis.circle").accessibilityLabel("操作") }
                    .disabled(!store.protocolReady)
            }
        }
        .summonSheet(item: $editor, onDismiss: { Task { await reload() } }) { route in
            switch route {
            case .bot: CreateBotView { _ in editor = nil }
            case .execution: SummonExecutionEditor()
            case .file: SummonFileEditor(space: space)
            case .wakeup(let item): SummonWakeupEditor(item: item, space: space)
            case .directory(let item): SummonDirectoryEditor(item: item)
            }
        }
    }

    @ViewBuilder
    private var resourceRows: some View {
        switch section {
        case .bots:
            ForEach(store.bots) { bot in
                NavigationLink {
                    BotDetailsView(botID: bot.id)
                } label: {
                    HStack {
                        MemberAvatar(bot: bot, size: 35)
                        Text(bot.name)
                        Spacer()
                        Text(bot.isPaused ? "已暂停" : "启用").foregroundStyle(.secondary)
                    }
                }
            }
        case .executions:
            ForEach(items, id: \.prettyPrinted) { item in
                if let ref = SummonReference(item["execution_ref"]) {
                    NavigationLink {
                        SummonExecutionView(ref: ref)
                    } label: {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(executionTitle(item, store: store))
                            Text("\(SummonFormat.status(item["status"].stringValue)) · \(SummonFormat.status(item["control"]["state"].stringValue))")
                                .summonFont(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            if nextCursor != nil {
                Button("加载更多执行记录") { Task { await reload(more: true) } }.disabled(loading)
            }
        case .files:
            ForEach(items, id: \.prettyPrinted) { item in
                if let ref = SummonReference(item["ref"]) {
                    NavigationLink(item["path"].string ?? store.label(ref)) { SummonFileView(ref: ref, room: space?.kind == "room" ? space : nil) }
                }
            }
        case .wakeups:
            wakeupSection("定时提醒与自定义订阅", items: items.filter { $0["rule"]["kind"].string != "room_base" })
            Section {
                Text("各群聊的基础消息关注规则请在对应群聊详情中调整。")
                    .summonFont(.footnote).foregroundStyle(.secondary)
            }
        case .connections:
            connectionSections
        }
    }

    private func wakeupSection(_ title: String, items: [SummonJSONValue]) -> some View {
        Section(title) {
            if items.isEmpty { Text("暂无规则").foregroundStyle(.secondary) }
            ForEach(items, id: \.prettyPrinted) { item in
                Button { editor = .wakeup(item) } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(store.name(for: item["bot_id"].stringValue) + " · " + wakeupTitle(item["rule"]))
                        Text(item["enabled"].bool == true ? "启用" : "已停用").summonFont(.caption).foregroundStyle(.secondary)
                    }
                }.disabled(!store.protocolReady)
            }
        }
    }

    private var connectionSections: some View {
        Group {
            Section("工作引擎") {
                ForEach(items, id: \.prettyPrinted) { item in
                    let id = item["id"].stringValue
                    let enabled = item["enabled"].bool == true
                    let available = item["available"].bool == true
                    let statusText = available ? "已就绪" : (!enabled ? "已停用" : "未检测到 CLI")
                    HStack {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(item["name"].string ?? id) · \(statusText)")
                            if let summary = item["summary"].string, !summary.isEmpty {
                                Text(summary).summonFont(.caption).foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        Button("自检") {
                            Task {
                                do {
                                    _ = try await store.request(path: "/api/engines/\(SummonAPIClient.component(id))/check", method: "POST", body: .object(["wake": .bool(true)]))
                                    await store.refresh()
                                } catch { self.error = error.localizedDescription }
                            }
                        }.disabled(!store.protocolReady || loading)
                        Button(enabled ? "停用" : "启用") {
                            Task {
                                do {
                                    _ = try await store.request(path: "/api/engines/\(SummonAPIClient.component(id))", method: "PATCH", body: .object(["enabled": .bool(!enabled)]))
                                    await store.refresh()
                                    await reload()
                                } catch { self.error = error.localizedDescription }
                            }
                        }.disabled(!store.protocolReady || loading)
                    }
                }
            }
            Section("执行目录") {
                ForEach(directories, id: \.prettyPrinted) { directory in
                    Button { editor = .directory(directory) } label: {
                        VStack(alignment: .leading) {
                            Text(directory["name"].stringValue)
                            Text(directory["path"].stringValue).summonFont(.caption).foregroundStyle(.secondary)
                        }
                    }.disabled(!store.protocolReady || directory["revision"].int == nil)
                }
            }
        }
    }

    private func reload(more: Bool = false) async {
        guard store.protocolReady, !loading else { return }
        loading = true; error = nil
        defer { loading = false }
        do {
            if section == .bots { await store.refresh(); return }
            if section == .executions {
                let page = try await store.executionPage(path, cursor: more ? nextCursor : nil)
                guard !Task.isCancelled else { return }
                items = (more ? items : []) + (page["items"].array ?? [])
                nextCursor = page["next_cursor"].string
            } else if section == .connections {
                async let enginesRes = store.request(path: "/api/engines")
                async let workspaces = store.list("/api/workspaces")
                let (e, w) = try await (enginesRes, workspaces)
                items = e["items"].array ?? []
                directories = w
            } else {
                items = try await store.list(path)
            }
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}

private enum SummonEditorRoute: Identifiable {
    case bot, execution, file, wakeup(SummonJSONValue), directory(SummonJSONValue)
    var id: String {
        switch self {
        case .bot: "bot"
        case .execution: "execution"
        case .file: "file"
        case .wakeup(let item): "wakeup" + item["id"].stringValue
        case .directory(let item): "directory" + item["id"].stringValue
        }
    }
}

private func wakeupTitle(_ rule: SummonJSONValue) -> String {
    switch rule["kind"].string {
    case "room_base": return rule["mode"].string == "all" ? "全部消息" : "仅 @ 或回复"
    case "time":
        let time = SummonDate.parse(rule["at"].string)?.formatted(date: .abbreviated, time: .shortened) ?? rule["at"].stringValue
        if let interval = rule["interval_ms"].int { return time + " · 每 \(Double(interval) / 60000) 分钟" }
        return time
    default:
        return [rule["type"].string, rule["author"]["id"].string, rule["room"].string].compactMap { $0 }.joined(separator: " · ")
    }
}

private struct SummonExecutionEditor: View {
    @Environment(SummonStore.self) private var store
    @State private var directories: [SummonJSONValue] = []
    @State private var directory = ""
    @State private var input = ""
    @State private var clientID = SummonStore.newID()

    var body: some View {
        SummonEditorForm(title: "打开本机执行会话", canSave: !input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, load: {
            directories = (try? await store.list("/api/workspaces")) ?? []
        }, save: {
            var body: [String: SummonJSONValue] = [
                "engine": .string("exec"),
                "input": .object(["shell": .string(input)])
            ]
            if !directory.isEmpty { body["workspace"] = SummonReference(kind: "workspace", id: directory).json }
            _ = try await store.request(path: "/api/executions", method: "POST", body: .object(body), clientID: clientID)
        }) {
            Picker("执行目录", selection: $directory) {
                Text("默认目录").tag("")
                ForEach(directories, id: \.prettyPrinted) { item in Text(item["name"].stringValue).tag(item["id"].stringValue) }
            }
            TextField("Shell 命令", text: $input, axis: .vertical).lineLimit(4...12).autocorrectionDisabled().textInputAutocapitalization(.never)
        }
        .onChange(of: directory) { _, _ in clientID = SummonStore.newID() }
        .onChange(of: input) { _, _ in clientID = SummonStore.newID() }
    }
}

private struct SummonEditorForm<Fields: View>: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let title: String
    var canSave = true
    var load: (() async throws -> Void)? = nil
    let save: () async throws -> Void
    @ViewBuilder let fields: () -> Fields
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                fields()
                if let error { InlineError(message: error) }
            }
            .navigationTitle(title)
            .task {
                guard let load else { return }
                busy = true; defer { busy = false }
                do { try await load() }
                catch { if !Task.isCancelled { self.error = error.localizedDescription } }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        busy = true; error = nil
                        Task {
                            defer { busy = false }
                            do { try await save(); dismiss() }
                            catch { if !Task.isCancelled { self.error = error.localizedDescription } }
                        }
                    }.disabled(busy || !canSave || !store.protocolReady)
                }
            }
        }
    }
}

struct SummonFileEditor: View {
    @Environment(SummonStore.self) private var store
    var space: SummonReference? = nil
    var before = SummonJSONValue.null
    var original = ""
    @State private var selection: SummonReference?
    @State private var path = ""
    @State private var text = ""

    var body: some View {
        SummonEditorForm(title: before == .null ? "新增资料" : "编辑资料",
                          canSave: selection != nil && !path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, save: save) {
            if before == .null && space == nil {
                Picker("资料空间", selection: $selection) {
                    Text("选择空间").tag(nil as SummonReference?)
                    ForEach(store.rooms) { room in Text(room.name).tag(Optional(SummonReference(kind: "room", id: room.id))) }
                    ForEach(store.bots) { bot in Text(bot.name + " 的私有资料").tag(Optional(SummonReference(kind: "bot", id: bot.id))) }
                }
            }
            TextField("文件路径", text: $path).autocorrectionDisabled().disabled(before != .null)
            TextField("正文", text: $text, axis: .vertical).lineLimit(8...24)
        }
        .onAppear {
            selection = space ?? SummonReference(before["space"])
            path = before["path"].string ?? ""
            text = original
        }
    }

    private func save() async throws {
        guard let selection else { return }
        var body: [String: SummonJSONValue] = [
            "space": selection.json, "path": .string(path.trimmingCharacters(in: .whitespacesAndNewlines)), "content_or_source": .string(text)
        ]
        if let revision = before["revision"].int {
            body["revision"] = .number(Double(revision))
            body["sources"] = before["sources"].array.map(SummonJSONValue.array)
        }
        _ = try await store.request(path: "/api/files", method: "POST", body: .object(body), clientID: SummonStore.newID())
    }
}

private struct SummonWakeupEditor: View {
    @Environment(SummonStore.self) private var store
    let item: SummonJSONValue
    let space: SummonReference?
    @State private var botID = ""
    @State private var kind = "event"
    @State private var roomID = ""
    @State private var mode = "all"
    @State private var eventType = "message"
    @State private var authorID = ""
    @State private var referenceKind = ""
    @State private var referenceID = ""
    @State private var at = Date()
    @State private var interval = ""
    @State private var enabled = true

    private var rule: SummonJSONValue { item["rule"] }
    private var bots: [SummonBot] {
        if let room = store.room(id: roomID) {
            return store.bots.filter { room.members.contains($0.id) }
        }
        return store.bots
    }

    var body: some View {
        SummonEditorForm(title: item == .null ? "新增订阅或提醒" : "编辑订阅", canSave: !botID.isEmpty, save: save) {
            if item == .null {
                Picker("接收 Bot", selection: $botID) {
                    Text("选择 Bot").tag("")
                    ForEach(bots) { bot in Text(bot.name).tag(bot.id) }
                }
                Picker("类型", selection: $kind) {
                    Text("事件订阅").tag("event")
                    Text("定时提醒").tag("time")
                }
            }
            if kind == "room_base" {
                Picker("关注范围", selection: $mode) {
                    Text("所有消息").tag("all")
                    Text("仅 @ 或回复").tag("mentions")
                }
            } else {
                Picker("会话范围", selection: $roomID) {
                    Text("全部可访问空间").tag("")
                    ForEach(store.rooms.filter { item == .null || $0.members.contains(botID) || $0.id == roomID }) { room in
                        Text(room.name).tag(room.id)
                    }
                }
                if kind == "time" {
                    DatePicker("提醒时间", selection: $at)
                    TextField("重复间隔（分钟，可选）", text: $interval).keyboardType(.decimalPad)
                } else {
                    TextField("事件类型", text: $eventType).autocorrectionDisabled()
                    Picker("作者", selection: $authorID) {
                        Text("任意").tag("")
                        Text(store.settings.userName).tag("user")
                        ForEach(bots) { bot in Text(bot.name).tag(bot.id) }
                        if let saved = rule["author"]["id"].string, saved != "user", !bots.contains(where: { $0.id == saved }) {
                            Text(saved + " · 当前作者").tag(saved)
                        }
                    }
                    TextField("对象类型（可选）", text: $referenceKind).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("对象 ID（可选）", text: $referenceID).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
            }
            Toggle("启用", isOn: $enabled)
        }.onAppear {
            kind = rule["kind"].string ?? "event"
            roomID = rule["room"].string ?? rule["room"]["id"].string
                ?? (rule["scope"]["kind"].string == "room" ? rule["scope"]["id"].string : nil)
                ?? (item == .null && space?.kind == "room" ? space?.id : nil) ?? ""
            botID = item["bot_id"].string ?? (space?.kind == "bot" ? space?.id : nil) ?? bots.first?.id ?? ""
            mode = rule["mode"].string ?? "all"
            eventType = rule["type"].string ?? "message"
            authorID = rule["author"]["id"].string ?? ""
            referenceKind = rule["ref"]["kind"].stringValue
            referenceID = rule["ref"]["id"].stringValue
            at = SummonDate.parse(rule["at"].string) ?? Date()
            interval = rule["interval_ms"].int.map { String(Double($0) / 60_000) } ?? ""
            enabled = item["enabled"].bool ?? true
        }
        .onChange(of: roomID) { _, _ in
            if item == .null && !bots.contains(where: { $0.id == botID }) { botID = "" }
        }
    }

    private func save() async throws {
        var settings: [String: SummonJSONValue] = ["kind": .string(kind)]
        switch kind {
        case "room_base":
            settings["room"] = .string(roomID)
            settings["mode"] = .string(mode)
        case "time":
            settings["at"] = .string(ISO8601DateFormatter().string(from: at))
            if !interval.isEmpty {
                let stored = rule["interval_ms"].int
                let initial = stored.map { String(Double($0) / 60_000) }
                let milliseconds = initial == interval ? stored.map(Double.init) : Double(interval).map { ($0 * 60_000).rounded() }
                guard let milliseconds, milliseconds >= 1000, milliseconds <= 9_007_199_254_740_991 else {
                    throw SummonAPIError.http(0, "重复间隔至少为 1 秒。")
                }
                settings["interval_ms"] = .number(milliseconds)
            }
            if !roomID.isEmpty { settings["scope"] = SummonReference(kind: "room", id: roomID).json }
            else if rule["scope"]["kind"].string != "room", rule["scope"].object != nil { settings["scope"] = rule["scope"] }
        default:
            settings["type"] = .string(eventType.trimmingCharacters(in: .whitespacesAndNewlines))
            if !roomID.isEmpty { settings["room"] = .string(roomID) }
            if !authorID.isEmpty {
                settings["author"] = authorID == rule["author"]["id"].string
                    ? rule["author"] : SummonReference(kind: authorID == "user" ? "user" : "bot", id: authorID).json
            }
            let type = referenceKind.trimmingCharacters(in: .whitespacesAndNewlines)
            let id = referenceID.trimmingCharacters(in: .whitespacesAndNewlines)
            guard type.isEmpty == id.isEmpty else { throw SummonAPIError.http(0, "请同时填写对象类型和 ID。") }
            if !type.isEmpty { settings["ref"] = SummonReference(kind: type, id: id).json }
        }
        var body: [String: SummonJSONValue] = ["bot": .string(botID), "event_or_time": .object(settings), "enabled": .bool(enabled)]
        if let id = item["id"].string, let revision = item["revision"].int {
            body["id"] = .string(id); body["revision"] = .number(Double(revision))
        }
        _ = try await store.request(path: "/api/wakeups", method: "POST", body: .object(body), clientID: SummonStore.newID())
    }
}

private struct SummonDirectoryEditor: View {
    @Environment(SummonStore.self) private var store
    let item: SummonJSONValue
    @State private var name = ""
    @State private var path = ""
    @State private var writable = false

    var body: some View {
        SummonEditorForm(title: item == .null ? "登记执行目录" : "编辑执行目录", canSave: !name.isEmpty && !path.isEmpty, save: {
            var body: [String: SummonJSONValue] = ["name": .string(name.trimmingCharacters(in: .whitespacesAndNewlines)),
                "path": .string(path.trimmingCharacters(in: .whitespacesAndNewlines)), "write": .bool(writable)]
            if let id = item["id"].string, let revision = item["revision"].int {
                body["revision"] = .number(Double(revision))
                _ = try await store.request(path: "/api/workspaces/" + SummonAPIClient.component(id), method: "PATCH", body: .object(body))
            } else { _ = try await store.request(path: "/api/workspaces", method: "POST", body: .object(body)) }
        }) {
            TextField("目录名称", text: $name)
            TextField("绝对路径", text: $path).autocorrectionDisabled().textInputAutocapitalization(.never)
            Toggle("允许写入", isOn: $writable)
        }.onAppear {
            name = item["name"].string ?? ""; path = item["path"].string ?? ""; writable = item["write"].bool ?? false
        }
    }
}
