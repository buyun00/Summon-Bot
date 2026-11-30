import SwiftUI
import Foundation

private let modelTint = SummonTheme.ok
private extension SummonJSONValue {
    var modelNumber: Double? { if case .number(let value) = self, value.isFinite { return value }; return nil }
}
private func modelMoney(_ value: SummonJSONValue) -> String {
    guard let amount = value["amount"].modelNumber else { return "—" }
    let formatter = NumberFormatter(); formatter.numberStyle = .currency; formatter.locale = Locale(identifier: "zh_CN")
    formatter.currencyCode = value["currency"].string ?? "USD"; formatter.maximumFractionDigits = 2
    return formatter.string(from: NSNumber(value: amount)) ?? "\(amount) \(value["currency"].stringValue)"
}
private enum ModelBrandLibrary {
    static let catalog: SummonJSONValue = {
        guard let url = Bundle.main.url(forResource: "ai-brands", withExtension: "json"), let data = try? Data(contentsOf: url), let value = try? JSONDecoder().decode(SummonJSONValue.self, from: data) else { return .null }
        return value
    }()
    static func brand(_ item: SummonJSONValue) -> String {
        if item["role"].stringValue == "executor" {
            let hint = "\(item["kind"].stringValue) \(item["id"].stringValue)".lowercased()
            if hint.contains("agy") || hint.contains("antigravity") { return "gemini" }
            if hint.contains("codex") { return "codex" }
            if hint.contains("claude") { return "claudecode" }
            if hint.contains("grok") { return "grok" }
        }
        let model = item["model"].stringValue.lowercased()
        for rule in catalog["models"].array ?? [] { let pair = rule.array ?? []; if pair.count == 2, model.range(of: pair[0].stringValue, options: .regularExpression) != nil { return pair[1].stringValue } }
        for key in ["provider", "kind"] { if let id = catalog["aliases"][item[key].stringValue.lowercased()].string { return id } }
        let host = URL(string: item["baseUrl"].stringValue)?.host?.lowercased() ?? ""
        for rule in catalog["hosts"].array ?? [] { let pair = rule.array ?? []; if pair.count == 2, host == pair[0].stringValue || host.hasSuffix(".\(pair[0].stringValue)") { return pair[1].stringValue } }
        return "ai"
    }
}
private struct ModelBrandImage: View {
    let item: SummonJSONValue
    var size: CGFloat = 24
    var body: some View { Image("AI-\(ModelBrandLibrary.brand(item))").resizable().renderingMode(.template).scaledToFit().foregroundStyle(modelTint).frame(width: size, height: size) }
}
private func modelWindowDuration(_ window: SummonJSONValue) -> Int? {
    if let minutes = window["durationMinutes"].int { return minutes }
    let name = window["name"].stringValue
    if name.range(of: "每周|周额|week", options: [.regularExpression, .caseInsensitive]) != nil { return 10080 }
    if name.range(of: "5\\s*小时|5\\s*hour", options: [.regularExpression, .caseInsensitive]) != nil { return 300 }
    return nil
}
private struct ModelGaugeData {
    var ring: Double?
    var dots: Int?
    var value = "—"
    var loading = false
    var showsBrand = true
    init(_ item: SummonJSONValue) {
        let executor = item["role"].stringValue == "executor"
        let usage = item["usage"]
        let awaiting = executor
            ? (item["enabled"].bool == false || item["configured"].bool == false)
            : (item["configured"].bool == false || item["id"].string == nil || usage["status"].string == "unconfigured")
        if awaiting {
            let label = item["label"].stringValue
            value = label.isEmpty ? (executor ? "未启用" : "待配置") : label
            showsBrand = false
            return
        }
        if usage["unsupported"].bool == true || usage["status"].string == "unsupported" {
            ring = 100
            value = "已连接"
            return
        }
        if usage.object == nil || usage["status"].string == "loading" { value = "读取中"; loading = true; return }
        let windows = (usage["windows"].array ?? []).filter { $0["remainingPercent"].modelNumber != nil }
        let primaryPool = windows.filter { ["primary", "codex"].contains($0["limitId"].stringValue) }
        let primary = primaryPool.isEmpty ? windows : primaryPool
        let main = primary.first { modelWindowDuration($0) == 10080 } ?? primary.first
        let short = primary.first { modelWindowDuration($0) == 300 && $0 != main }
        let money = (usage["balances"].array ?? []) + (usage["balance"].object != nil ? [usage["balance"]] : [])
        if item["kind"].stringValue == "api" { ring = 100; value = (money.first(where: { $0["currency"].stringValue == "CNY" }) ?? money.first).map(modelMoney) ?? "暂无余额"; return }
        if let main, let remaining = main["remainingPercent"].modelNumber { ring = min(100, max(0, remaining)) }
        if let short, let remaining = short["remainingPercent"].modelNumber { dots = Int(ceil(min(100, max(0, remaining)) / 25)); value = "" }
        else if let ring { value = "\(Int(ring.rounded()))%" }
        else { value = "暂无额度" }
    }
}
struct ModelQuotaSignal: View {
    @Environment(\.colorScheme) private var colorScheme
    let item: SummonJSONValue
    let label: String
    let action: () -> Void
    var body: some View {
        let gauge = ModelGaugeData(item)
        let trackColor = colorScheme == .dark ? Color.white.opacity(0.14) : Color.black.opacity(0.10)
        Button(action: action) {
            VStack(spacing: 1) {
                ZStack(alignment: .top) {
                    Canvas { context, _ in
                        var track = Path(); track.addArc(center: CGPoint(x: 32, y: 29), radius: 23, startAngle: .degrees(135), endAngle: .degrees(405), clockwise: false)
                        context.stroke(track, with: .color(trackColor), style: StrokeStyle(lineWidth: 3.2, lineCap: .round))
                        if let remaining = gauge.ring, remaining > 0 { var progress = Path(); progress.addArc(center: CGPoint(x: 32, y: 29), radius: 23, startAngle: .degrees(135), endAngle: .degrees(135 + 270 * remaining / 100), clockwise: false); context.stroke(progress, with: .color(remaining < 10 ? SummonTheme.warn : modelTint), style: StrokeStyle(lineWidth: 3.2, lineCap: .round)) }
                        if let dots = gauge.dots { for (index, point) in [CGPoint(x: 21, y: 49), CGPoint(x: 28.5, y: 51.5), CGPoint(x: 35.5, y: 51.5), CGPoint(x: 43, y: 49)].enumerated() { context.fill(Path(ellipseIn: CGRect(x: point.x - 1.9, y: point.y - 1.9, width: 3.8, height: 3.8)), with: .color(index < dots ? modelTint : trackColor)) } }
                    }
                    if gauge.loading { ProgressView().controlSize(.small).tint(modelTint).frame(width: 24, height: 24).padding(.top, 16) }
                    else if gauge.showsBrand { ModelBrandImage(item: item).padding(.top, 16) }
                    if !gauge.value.isEmpty { Text(gauge.value).font(.system(size: 11)).foregroundStyle(modelTint).padding(.top, 44) }
                }.frame(width: 64, height: 59)
                Text(label).font(.system(size: 10, weight: .semibold)).kerning(1).foregroundStyle(modelTint)
            }.padding(.vertical, 3).frame(maxWidth: .infinity)
        }.buttonStyle(SummonPressStyle()).accessibilityLabel("\(label) \(item["name"].stringValue)，\(gauge.value)，查看额度")
    }
}
private struct ModelUsageDetails: View {
    let item: SummonJSONValue
    var body: some View {
        let usage = item["usage"]
        let isExecutor = item["role"].stringValue == "executor"
        let enabledEngines = (item["enabledEngines"].array ?? []).compactMap { $0["shortLabel"].string ?? $0["name"].string }.filter { !$0.isEmpty }
        let subtitle = item["model"].stringValue.isEmpty ? (isExecutor ? item["roleLabel"].stringValue : "") : item["model"].stringValue
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                ModelBrandImage(item: item, size: 32)
                VStack(alignment: .leading, spacing: 5) {
                    Text(item["name"].stringValue).summonFont(.headline)
                    if !subtitle.isEmpty { Text(subtitle).summonFont(.caption).foregroundStyle(.secondary) }
                }
            }
            ForEach(Array(((usage["balances"].array ?? []) + (usage["balance"].object != nil ? [usage["balance"]] : [])).enumerated()), id: \.offset) { _, balance in Text(modelMoney(balance)).summonFont(.title2).foregroundStyle(modelTint) }
            ForEach(Array((usage["windows"].array ?? []).enumerated()), id: \.offset) { _, window in
                VStack(alignment: .leading, spacing: 8) {
                    HStack { Text(window["name"].stringValue); Spacer(); Text(window["remainingPercent"].modelNumber.map { "\(Int($0.rounded()))% 剩余" } ?? "—").foregroundStyle(modelTint) }.summonFont(.subheadline)
                    if let remaining = window["remainingPercent"].modelNumber { ProgressView(value: min(100, max(0, remaining)), total: 100).tint(modelTint) }
                    if let reset = SummonDate.parse(window["resetsAt"].string) { Text("重置：\(reset.formatted(date: .abbreviated, time: .shortened))").summonFont(.caption).foregroundStyle(.secondary) }
                }
            }
            if usage["credits"].modelNumber != nil { Text("附加点数 \(usage["credits"].stringValue) credits").summonFont(.caption).foregroundStyle(.secondary) }
            if usage["unlimited"].bool == true { Text("额外额度不设限").foregroundStyle(modelTint) }
            if usage["status"].stringValue == "not_connected" { Text(usage["note"].stringValue.isEmpty ? "未启用" : usage["note"].stringValue).summonFont(.caption).foregroundStyle(.secondary) }
            else if usage["status"].stringValue == "unconfigured" { Text("选择默认模型后读取额度").summonFont(.caption).foregroundStyle(.secondary) }
            else if usage["status"].stringValue == "loading" { Text("正在读取额度…").summonFont(.caption).foregroundStyle(.secondary) }
            else if usage["unsupported"].bool == true || usage["status"].stringValue == "unsupported" { Text(usage["note"].stringValue.isEmpty ? "已连接 · 未提供额度接口" : usage["note"].stringValue).summonFont(.caption).foregroundStyle(.secondary) }
            else if usage["status"].stringValue == "shared" { Text(usage["note"].stringValue).summonFont(.caption).foregroundStyle(.secondary) }
            else if usage["status"].stringValue == "error" { Text(usage["stale"].bool == true ? "上次读取 · 当前暂未更新" : (usage["error"].stringValue.isEmpty ? "暂时无法读取" : usage["error"].stringValue)).summonFont(.caption).foregroundStyle(.orange) }
            else if (usage["windows"].array ?? []).isEmpty && (usage["balances"].array ?? []).isEmpty && usage["balance"].object == nil { Text("供应商未返回额度数值").summonFont(.caption).foregroundStyle(.secondary) }
            if isExecutor && enabledEngines.count > 1 { Text("已启用：\(enabledEngines.joined(separator: " · "))").summonFont(.caption).foregroundStyle(.secondary) }
            if let checked = SummonDate.parse(usage["checkedAt"].string) { Text("更新于 \(checked.formatted(date: .abbreviated, time: .shortened))").summonFont(.caption).foregroundStyle(.secondary) }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}
struct ModelQuotaDetailsView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(SummonStore.self) private var store
    let item: SummonJSONValue
    var embedded = false
    var body: some View {
        if embedded {
            quotaContent
        } else {
            NavigationStack {
                quotaContent
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
            .presentationCornerRadius(28)
        }
    }

    private var quotaContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                ModelUsageDetails(item: item)
                Divider()
                NavigationLink("管理模型连接") { ModelSettingsView(embedded: true) }
            }
            .padding(24)
        }
        .background(SummonTheme.background)
        .navigationTitle(item["role"].stringValue == "executor" ? "工作引擎额度" : "聊天模型额度")
        .navigationBarTitleDisplayMode(.inline)
    }
}

@MainActor struct ModelSettingsView: View {
    var embedded = false
    @Environment(SummonStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var data: SummonJSONValue = .null
    @State private var draft: SummonJSONValue = .null
    @State private var login: SummonJSONValue = .null
    @State private var error: String?
    @State private var busy = false
    private var entries: [SummonJSONValue] { data["connections"].array ?? [] }
    private var selected: SummonJSONValue { entries.first { $0["id"] == draft["id"] } ?? .null }
    var body: some View {
        if embedded {
            formContent
                .navigationTitle("模型连接")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) { Button("刷新") { run { try await store.refreshModelUsage(force: true); try await reload() } }.disabled(busy) }
                }
        } else {
            NavigationStack {
                formContent
                    .navigationTitle("模型连接")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } }
                        ToolbarItem(placement: .topBarTrailing) { Button("刷新") { run { try await store.refreshModelUsage(force: true); try await reload() } }.disabled(busy) }
                    }
            }
        }
    }
    private var formContent: some View {
        Form {
            if let error { Section { Text(error).foregroundStyle(.orange) } }
            Section("聊天模型") { ModelUsageDetails(item: store.modelSummary["chat"]) }
            if store.modelSummary["work"].object != nil {
                Section("工作引擎") { ModelUsageDetails(item: store.modelSummary["work"]) }
            }
            if !entries.filter({ $0["configured"].bool == true }).isEmpty {
                Section("角色模型分配") {
                    let configured = entries.filter { $0["configured"].bool == true }
                    let routing = data["roleRouting"]
                    ForEach([("fast_read", "快读", false), ("task_observer", "任务监督", true), ("conversation", "主对话", false), ("pi_session", "独立 Pi", false)], id: \.0) { key, title, optionalFollowFast in
                        let slot = routing[key]
                        let currentConnID = slot["connection_id"].string ?? ""
                        let currentModel = slot["model"].string ?? ""
                        let connName = configured.first(where: { $0["id"].string == currentConnID })?["name"].string ?? (optionalFollowFast ? "跟随快读（默认）" : "默认")
                        Menu {
                            if optionalFollowFast {
                                Button("跟随快读（默认）") {
                                    run {
                                        var next = routing.object ?? [:]
                                        next[key] = .null
                                        data = try await store.request(path: "/api/model-settings/routing", method: "POST", body: .object(["roleRouting": .object(next)]))
                                    }
                                }
                            }
                            ForEach(Array(configured.enumerated()), id: \.offset) { _, conn in
                                let cid = conn["id"].stringValue
                                let cname = conn["name"].stringValue
                                let cmodel = conn["model"].stringValue
                                Button("\(cname) · \(cmodel)") {
                                    run {
                                        var next = routing.object ?? [:]
                                        next[key] = .object([
                                            "connection_id": .string(cid),
                                            "model": .string(cmodel),
                                            "thinking_level": key == "fast_read" || key == "task_observer" ? .string("off") : .string("high"),
                                        ])
                                        data = try await store.request(path: "/api/model-settings/routing", method: "POST", body: .object(["roleRouting": .object(next)]))
                                    }
                                }
                            }
                        } label: {
                            HStack {
                                Text(title).foregroundStyle(.primary)
                                Spacer()
                                Text(currentConnID.isEmpty && optionalFollowFast ? "跟随快读（默认）" : (currentModel.isEmpty ? connName : "\(connName) · \(currentModel)"))
                                    .summonFont(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                        }
                        .disabled(busy)
                    }
                }
            }
            Section("默认模型连接") {
                ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                    Button { draft = entry; login = .null } label: {
                        HStack(spacing: 12) {
                            ModelBrandImage(item: entry)
                            VStack(alignment: .leading) {
                                Text(entry["name"].stringValue)
                                Text(entry["model"].stringValue).summonFont(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            VStack(alignment: .trailing) {
                                if entry["active"].bool == true { Text("默认").foregroundStyle(modelTint) }
                                if entry["configured"].bool == false { Text("待连接").foregroundStyle(.secondary) }
                            }.summonFont(.caption)
                        }
                    }
                }
                Menu("添加连接") { ForEach(["codex", "grok", "api"], id: \.self) { kind in Button(kind == "codex" ? "Codex 订阅" : kind == "grok" ? "Grok 订阅" : "通用 API") { draft = .object(["kind": .string(kind), "name": .string(kind == "codex" ? "Codex 订阅" : kind == "grok" ? "Grok 订阅" : "通用 API"), "model": .string(kind == "codex" ? "gpt-6-luna" : kind == "grok" ? "grok-4.7" : "")]); login = .null } } }
            }
            if draft.object != nil {
                ModelConnectionForm(entry: draft, selected: selected, presets: data["presets"].array ?? [], busy: busy,
                    save: { payload in run { try await save(payload) } },
                    importCodex: { run { data = try await store.request(path: "/api/model-settings/local/import", method: "POST", body: .object(["kind": draft["kind"]])); draft = entries.first { $0["id"].stringValue == data["importedId"].stringValue } ?? .null; try await store.refreshModelUsage(force: true) } },
                    authorize: { run { login = try await store.request(path: "/api/model-settings/connections/\(component(selected["id"]))/login", method: "POST", body: .object([:])) } },
                    setDefault: { id in run {
                        data = try await store.request(path: "/api/model-settings/active", method: "POST", body: .object(["id": id]))
                        try await store.refreshModelUsage(force: true)
                    } },
                    remove: { run { data = try await store.request(path: "/api/model-settings/connections/\(component(selected["id"]))", method: "DELETE"); draft = entries.first { $0["active"].bool == true } ?? .null; try await store.refreshModelUsage(force: true) } },
                    discover: { try await store.request(path: "/api/model-settings/connections/\(component(selected["id"]))/models?discover=1")["models"].array ?? [] })
                    .id("\(draft["id"].stringValue)-\(draft["kind"].stringValue)-\(selected["configured"].stringValue)")
            }
            if ["starting", "waiting"].contains(login["status"].stringValue) { Section("订阅授权") { Text(login["userCode"].stringValue).summonFont(.title2).textSelection(.enabled); if let url = URL(string: login["verificationUri"].stringValue), ["https", "http"].contains(url.scheme ?? "") { Link("打开授权页面", destination: url) }; Button("取消授权") { run { login = try await store.request(path: "/api/model-settings/connections/\(component(login["id"]))/login", method: "DELETE") } } } }
            if !login["error"].stringValue.isEmpty { Text(login["error"].stringValue).foregroundStyle(.orange) }
            Section { Text("新建 Bot 使用这里选择的默认模型。").summonFont(.caption).foregroundStyle(.secondary) }
        }
        .scrollContentBackground(.hidden)
        .task(id: store.protocolReady) { guard store.protocolReady else { return }; do { try await reload() } catch { if !Task.isCancelled { self.error = error.localizedDescription } } }
        .task(id: login["id"].stringValue + login["status"].stringValue) { await pollLogin() }
    }
    private func component(_ value: SummonJSONValue) -> String { SummonAPIClient.component(value.stringValue) }
    private func run(_ action: @escaping @MainActor () async throws -> Void) { guard !busy else { return }; Task { busy = true; error = nil; defer { busy = false }; do { try await action() } catch { if !Task.isCancelled { self.error = error.localizedDescription } } } }
    private func reload() async throws {
        data = try await store.request(path: "/api/model-settings")
        if draft.object == nil { draft = entries.first { $0["active"].bool == true } ?? entries.first ?? .null }
        try await store.refreshModelUsage()
    }
    private func save(_ payload: SummonJSONValue) async throws {
        let ids = Set(entries.map { $0["id"].stringValue })
        data = try await store.request(path: "/api/model-settings/connections", method: "POST", body: payload)
        guard let entry = entries.first(where: { payload["id"].string != nil ? $0["id"] == payload["id"] : !ids.contains($0["id"].stringValue) }) else { return }
        draft = entry
        if entry["kind"].stringValue != "api", entry["configured"].bool != true {
            login = try await store.request(path: "/api/model-settings/connections/\(component(entry["id"]))/login", method: "POST", body: .object([:]))
        }
        try await store.refreshModelUsage(force: true)
    }
    private func pollLogin() async {
        guard ["starting", "waiting"].contains(login["status"].stringValue) else { return }
        do { while !Task.isCancelled { try await Task.sleep(for: .seconds(2)); let result = try await store.request(path: "/api/model-settings/connections/\(component(login["id"]))/login"); login = result; if !["starting", "waiting"].contains(result["status"].stringValue) { if result["status"].stringValue == "completed" { try await reload() }; break } } } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}

@MainActor struct ModelThinkingField: View {
    let label: String
    let defaultLabel: String
    let suggestions: [SummonJSONValue]?
    @Binding var value: String

    var body: some View {
        let levels = suggestions?.compactMap(\.string) ?? ["minimal", "low", "medium", "high", "xhigh", "max"]
        let options = (["off"] + levels).reduce(into: [String]()) { values, level in
            if !level.isEmpty, !values.contains(level) { values.append(level) }
        }
        HStack {
            TextField(label, text: $value, prompt: Text(defaultLabel)).textInputAutocapitalization(.never).autocorrectionDisabled()
            Menu {
                Button(defaultLabel) { value = "" }
                ForEach(options, id: \.self) { level in Button(level == "off" ? "关闭思考" : level) { value = level } }
            } label: {
                Image(systemName: "chevron.up.chevron.down").accessibilityLabel("选择\(label)")
            }
        }
    }
}

@MainActor private struct ModelConnectionForm: View {
    let entry: SummonJSONValue
    let selected: SummonJSONValue
    let presets: [SummonJSONValue]
    let busy: Bool
    let save: (SummonJSONValue) -> Void
    let importCodex: () -> Void
    let authorize: () -> Void
    let setDefault: (SummonJSONValue) -> Void
    let remove: () -> Void
    let discover: () async throws -> [SummonJSONValue]
    @State private var fields: [String: SummonJSONValue] = [:]
    @State private var choices: [SummonJSONValue] = []
    @State private var error: String?
    private var kind: String { entry["kind"].stringValue }
    private var modelChoices: [SummonJSONValue] {
        let preset = presets.first { $0["id"].string == fields["provider"]?.string }
        let ids = Set(choices.compactMap { $0["id"].string })
        return choices + (preset?["models"].array ?? []).filter { !ids.contains($0["id"].stringValue) }
    }
    private var thinkingLevels: [SummonJSONValue]? {
        let model = fields["model"]?.stringValue
        return modelChoices.first { $0["id"].string == model }?["thinkingLevels"].array
            ?? (model == selected["model"].string ? selected["thinkingLevels"].array : nil)
    }
    private func binding(_ key: String) -> Binding<String> { Binding(get: { fields[key]?.stringValue ?? "" }, set: { fields[key] = .string($0) }) }
    var body: some View {
        Section("连接配置") {
            TextField("连接名称", text: binding("name"))
            if kind == "api" {
                TextField("服务商 ID", text: binding("provider")).textInputAutocapitalization(.never).autocorrectionDisabled()
                Menu("应用服务商预设") {
                    ForEach(presets, id: \.prettyPrinted) { preset in
                        Button(preset["name"].stringValue) {
                            fields["provider"] = preset["id"]; fields["baseUrl"] = preset["baseUrl"]; fields["api"] = preset["api"]
                            choices = []
                        }
                    }
                }
                Picker("接口协议", selection: binding("api")) { Text("OpenAI Chat Completions").tag("openai-completions"); Text("OpenAI Responses").tag("openai-responses"); Text("Anthropic Messages").tag("anthropic-messages") }
                TextField("API 地址", text: binding("baseUrl")).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                SecureField(selected["configured"].bool == true ? "API Key（留空保留）" : "API Key", text: binding("apiKey")).textInputAutocapitalization(.never).autocorrectionDisabled()
                Toggle("这个服务无需 API Key", isOn: Binding(get: { fields["allowNoKey"]?.bool == true }, set: { fields["allowNoKey"] = .bool($0) }))
            } else {
                Text(selected["configured"].bool == true ? "订阅已连接" : "保存后通过设备码授权").foregroundStyle(modelTint)
                if selected.object == nil { Button("导入服务器上的 \(kind == "codex" ? "Codex" : "Grok") 登录", action: importCodex) }
                if selected.object != nil && !["codex-local", "grok-local"].contains(selected["authMode"].stringValue) { Button("授权订阅", action: authorize) }
            }
            TextField("默认模型 ID", text: binding("model")).textInputAutocapitalization(.never).autocorrectionDisabled()
            if selected.object != nil { Button("获取模型目录") { Task { do { choices = try await discover() } catch { self.error = error.localizedDescription } } } }
            if !modelChoices.isEmpty { Menu("选择模型") { ForEach(Array(modelChoices.enumerated()), id: \.offset) { _, choice in Button(choice["name"].string ?? choice["id"].stringValue) { fields["model"] = choice["id"] } } } }
            ModelThinkingField(label: "思考强度", defaultLabel: "供应商默认", suggestions: thinkingLevels, value: binding("thinkingLevel"))
            TextField("上下文上限 · Token", text: binding("contextWindow"), prompt: Text("留空使用模型默认")).keyboardType(.numberPad)
            TextField("输出上限 · Token", text: binding("maxTokens"), prompt: Text("留空使用模型默认")).keyboardType(.numberPad)
            if kind == "api" { TextField("余额查询路径（可选）", text: binding("balancePath")).textInputAutocapitalization(.never); TextField("余额 JSON 字段（可选）", text: binding("balanceField")).textInputAutocapitalization(.never); TextField("余额币种（默认 USD）", text: binding("balanceCurrency")) }
            if let error { Text(error).foregroundStyle(.orange) }
            Button(busy ? "正在保存…" : kind == "api" || selected["configured"].bool == true ? "保存配置" : "保存并授权") {
                var payload = fields
                for key in ["usage", "identity", "configured", "active", "effectiveBudget", "thinkingLevels"] { payload.removeValue(forKey: key) }
                for key in ["contextWindow", "maxTokens"] { payload[key] = fields[key] ?? .null }
                let level = fields["thinkingLevel"]?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                payload["thinkingLevel"] = level.isEmpty ? .null : .string(level)
                save(.object(payload))
            }
            if let id = selected["id"].string {
                let isDefault = selected["active"].bool == true
                Button(isDefault ? "取消默认" : "设为默认") { setDefault(isDefault ? .null : .string(id)) }
                if !isDefault { Button("移除此连接", role: .destructive, action: remove) }
            }
        }.disabled(busy).onAppear {
            fields = entry.object ?? [:]; fields["apiKey"] = .string("")
            for (key, value) in ["provider": SummonJSONValue.string("openai-compatible"), "api": .string("openai-completions")] { if fields[key] == nil { fields[key] = value } }
        }
    }
}
