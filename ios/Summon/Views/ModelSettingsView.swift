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
            let hint = "\(item["brand"].stringValue) \(item["kind"].stringValue) \(item["id"].stringValue)".lowercased()
            if hint.contains("agy") || hint.contains("antigravity") { return "gemini" }
            if hint.contains("codex") { return "codex" }
            if hint.contains("claude") { return "claudecode" }
            if hint.contains("grok") { return "grok" }
            if hint.contains("opencode") { return "opencode" }
        }
        let model = item["model"].stringValue.lowercased()
        for rule in catalog["models"].array ?? [] { let pair = rule.array ?? []; if pair.count == 2, model.range(of: pair[0].stringValue, options: .regularExpression) != nil { return pair[1].stringValue } }
        for key in ["brand", "provider", "kind"] { if let id = catalog["aliases"][item[key].stringValue.lowercased()].string { return id } }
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
func modelQuotaTanks(from summary: SummonJSONValue) -> [SummonJSONValue] {
    if let tanks = summary["tanks"].array, !tanks.isEmpty { return tanks }
    if summary["chat"].object != nil { return [summary["chat"]] }
    return []
}

private func modelCooldownShort(_ cooldown: SummonJSONValue) -> String {
    guard let until = SummonDate.parse(cooldown["until"].string) else { return "冷却中" }
    let mins = max(1, Int(ceil(until.timeIntervalSinceNow / 60)))
    return mins >= 60 ? "\(mins / 60)h" : "\(mins)m"
}

private struct ModelGaugeData {
    var ring: Double?
    var dots: Int?
    var value = "—"
    var loading = false
    var showsBrand = true
    var isLow = false
    var isBalance = false
    var isUnknown = false
    init(_ item: SummonJSONValue) {
        let executor = item["role"].stringValue == "executor"
        let usage = item["usage"]
        let status = usage["status"].stringValue
        let awaiting = executor
            ? (item["enabled"].bool == false || item["configured"].bool == false)
            : (item["configured"].bool == false || (item["id"].string == nil && item["tankId"].string == nil) || status == "unconfigured")
        if awaiting {
            let label = item["label"].stringValue
            value = label.isEmpty ? (executor ? "未启用" : "待配置") : label
            showsBrand = false
            isUnknown = true
            return
        }
        if status == "cooling_down" || (item["cooldown"]["until"].string != nil && (SummonDate.parse(item["cooldown"]["until"].string)?.timeIntervalSinceNow ?? 0) > 0) {
            ring = 0
            value = "冷却 \(modelCooldownShort(item["cooldown"]))"
            isLow = true
            return
        }
        if usage["unsupported"].bool == true || status == "unsupported" {
            isBalance = true
            value = "已连接"
            return
        }
        if usage.object == nil || status == "loading" { value = "读取中"; loading = true; isUnknown = true; return }
        if status == "not_connected" { value = "未登录"; isUnknown = true; return }
        let windows = (usage["windows"].array ?? []).filter { $0["remainingPercent"].modelNumber != nil }
        let primaryPool = windows.filter { ["primary", "codex"].contains($0["limitId"].stringValue) }
        let primary = primaryPool.isEmpty ? windows : primaryPool
        let main = primary.first { modelWindowDuration($0) == 10080 } ?? primary.first
        let short = primary.first { modelWindowDuration($0) == 300 && $0 != main }
        let money = (usage["balances"].array ?? []) + (usage["balance"].object != nil ? [usage["balance"]] : [])
        if status == "error" && windows.isEmpty && money.isEmpty {
            isUnknown = true
            isLow = true
            value = "暂不可读"
            return
        }
        if item["kind"].stringValue == "api" && windows.isEmpty {
            isBalance = true
            value = (money.first(where: { $0["currency"].stringValue == "CNY" }) ?? money.first).map(modelMoney) ?? "按量计费"
            return
        }
        if let main, let remaining = main["remainingPercent"].modelNumber {
            let clamped = min(100, max(0, remaining))
            ring = clamped
            if clamped <= 15 { isLow = true }
        }
        if let short, let remaining = short["remainingPercent"].modelNumber {
            let clamped = min(100, max(0, remaining))
            dots = Int(ceil(clamped / 25))
            if clamped <= 15 { isLow = true }
            value = ""
        } else if let ring {
            value = "\(Int(ring.rounded()))%"
        } else if !money.isEmpty {
            isBalance = true
            value = (money.first(where: { $0["currency"].stringValue == "CNY" }) ?? money.first).map(modelMoney) ?? "余额"
        } else {
            isUnknown = true
            value = "未知"
        }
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
        let accentColor = gauge.isLow ? SummonTheme.warn : modelTint
        Button(action: action) {
            VStack(spacing: 1) {
                ZStack(alignment: .top) {
                    Canvas { context, _ in
                        var track = Path(); track.addArc(center: CGPoint(x: 32, y: 29), radius: 23, startAngle: .degrees(135), endAngle: .degrees(405), clockwise: false)
                        let trackStyle = gauge.isUnknown
                            ? StrokeStyle(lineWidth: 2.4, lineCap: .round, dash: [2, 5])
                            : StrokeStyle(lineWidth: gauge.isBalance ? 2.6 : 3.2, lineCap: .round)
                        context.stroke(track, with: .color(trackColor), style: trackStyle)
                        if let remaining = gauge.ring, remaining > 0 {
                            var progress = Path()
                            progress.addArc(center: CGPoint(x: 32, y: 29), radius: 23, startAngle: .degrees(135), endAngle: .degrees(135 + 270 * remaining / 100), clockwise: false)
                            context.stroke(progress, with: .color(accentColor), style: StrokeStyle(lineWidth: 3.2, lineCap: .round))
                        }
                        if let dots = gauge.dots {
                            for (index, point) in [CGPoint(x: 21, y: 49), CGPoint(x: 28.5, y: 51.5), CGPoint(x: 35.5, y: 51.5), CGPoint(x: 43, y: 49)].enumerated() {
                                context.fill(Path(ellipseIn: CGRect(x: point.x - 1.9, y: point.y - 1.9, width: 3.8, height: 3.8)), with: .color(index < dots ? accentColor : trackColor))
                            }
                        }
                    }
                    if gauge.loading { ProgressView().controlSize(.small).tint(accentColor).frame(width: 24, height: 24).padding(.top, 16) }
                    else if gauge.showsBrand { ModelBrandImage(item: item).padding(.top, 16) }
                    if !gauge.value.isEmpty { Text(gauge.value).font(.system(size: 10.5)).foregroundStyle(accentColor).lineLimit(1).padding(.top, 44) }
                }.frame(width: 64, height: 59)
                Text(label).font(.system(size: 10, weight: .semibold)).kerning(0.5).foregroundStyle(accentColor).lineLimit(1)
            }.padding(.vertical, 3).frame(maxWidth: .infinity)
        }.buttonStyle(SummonPressStyle()).accessibilityLabel("\(label) \(item["name"].stringValue)，\(gauge.value)，查看额度")
    }
}
private struct ModelUsageDetails: View {
    let item: SummonJSONValue
    var body: some View {
        let usage = item["usage"]
        let coveredTools: [String] = (item["coveredTools"].array ?? []).compactMap { $0["name"].string ?? $0["id"].string }
        let coveredConns: [String] = (item["coveredConnections"].array ?? []).compactMap { $0["name"].string ?? $0["id"].string }
        let titleText = item["name"].stringValue.isEmpty ? item["label"].stringValue : item["name"].stringValue
        let subtitle = !item["subtitle"].stringValue.isEmpty
            ? item["subtitle"].stringValue
            : (!item["model"].stringValue.isEmpty ? item["model"].stringValue : item["roleLabel"].stringValue)
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                ModelBrandImage(item: item, size: 32)
                VStack(alignment: .leading, spacing: 5) {
                    Text(titleText).summonFont(.headline)
                    if !subtitle.isEmpty { Text(subtitle).summonFont(.caption).foregroundStyle(.secondary) }
                }
            }
            if let until = SummonDate.parse(item["cooldown"]["until"].string), until.timeIntervalSinceNow > 0 {
                Text("配额冷却中（预计恢复：\(until.formatted(date: .abbreviated, time: .shortened))）")
                    .summonFont(.caption).foregroundStyle(.orange)
            }
            ForEach(Array(((usage["balances"].array ?? []) + (usage["balance"].object != nil ? [usage["balance"]] : [])).enumerated()), id: \.offset) { _, balance in Text(modelMoney(balance)).summonFont(.title2).foregroundStyle(modelTint) }
            ForEach(Array((usage["windows"].array ?? []).enumerated()), id: \.offset) { _, window in
                VStack(alignment: .leading, spacing: 8) {
                    HStack { Text(window["name"].stringValue); Spacer(); Text(window["remainingPercent"].modelNumber.map { "\(Int($0.rounded()))% 剩余" } ?? "—").foregroundStyle(modelTint) }.summonFont(.subheadline)
                    if let remaining = window["remainingPercent"].modelNumber { ProgressView(value: min(100, max(0, remaining)), total: 100).tint(remaining <= 15 ? SummonTheme.warn : modelTint) }
                    if let reset = SummonDate.parse(window["resetsAt"].string) { Text("重置：\(reset.formatted(date: .abbreviated, time: .shortened))").summonFont(.caption).foregroundStyle(.secondary) }
                }
            }
            if usage["credits"].modelNumber != nil { Text("附加点数 \(usage["credits"].stringValue) credits").summonFont(.caption).foregroundStyle(.secondary) }
            if usage["unlimited"].bool == true { Text("额外额度不设限").foregroundStyle(modelTint) }
            if usage["status"].stringValue == "not_connected" { Text(usage["note"].stringValue.isEmpty ? "未登录" : usage["note"].stringValue).summonFont(.caption).foregroundStyle(.secondary) }
            else if usage["status"].stringValue == "unconfigured" { Text("配置后自动读取额度").summonFont(.caption).foregroundStyle(.secondary) }
            else if usage["status"].stringValue == "loading" { Text("正在读取额度…").summonFont(.caption).foregroundStyle(.secondary) }
            else if usage["unsupported"].bool == true || usage["status"].stringValue == "unsupported" { Text(usage["note"].stringValue.isEmpty ? "已连接 · 未提供额度接口" : usage["note"].stringValue).summonFont(.caption).foregroundStyle(.secondary) }
            else if usage["status"].stringValue == "shared" { Text(usage["note"].stringValue).summonFont(.caption).foregroundStyle(.secondary) }
            else if usage["status"].stringValue == "error" { Text(usage["stale"].bool == true ? "上次读取 · 当前暂未更新" : (usage["error"].stringValue.isEmpty ? "暂时无法读取" : usage["error"].stringValue)).summonFont(.caption).foregroundStyle(.orange) }
            else if (usage["windows"].array ?? []).isEmpty && (usage["balances"].array ?? []).isEmpty && usage["balance"].object == nil && usage["status"].stringValue != "cooling_down" { Text("供应商未返回额度数值").summonFont(.caption).foregroundStyle(.secondary) }
            if !coveredTools.isEmpty || !coveredConns.isEmpty {
                let parts = coveredConns + coveredTools
                Text("共用此油箱：\(parts.joined(separator: " · "))").summonFont(.caption).foregroundStyle(.secondary)
            }
            if let checked = SummonDate.parse(usage["checkedAt"].string) { Text("更新于 \(checked.formatted(date: .abbreviated, time: .shortened))").summonFont(.caption).foregroundStyle(.secondary) }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}
struct ModelQuotaDetailsView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(SummonStore.self) private var store
    let item: SummonJSONValue
    var allTanks: [SummonJSONValue] = []
    var embedded = false
    @State private var selectedID: String = ""

    private var activeTank: SummonJSONValue {
        if !selectedID.isEmpty, let match = allTanks.first(where: { $0["id"].stringValue == selectedID }) {
            return match
        }
        return item
    }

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
                ModelUsageDetails(item: activeTank)
                if allTanks.count > 1 {
                    Divider()
                    VStack(alignment: .leading, spacing: 8) {
                        Text("全部额度油箱（\(allTanks.count)）").summonFont(.caption).foregroundStyle(.secondary)
                        ForEach(Array(allTanks.enumerated()), id: \.offset) { _, tank in
                            let tid = tank["id"].stringValue
                            let isCurrent = tid == activeTank["id"].stringValue
                            let gauge = ModelGaugeData(tank)
                            Button {
                                selectedID = tid
                            } label: {
                                HStack {
                                    Text(tank["label"].stringValue.isEmpty ? tank["name"].stringValue : tank["label"].stringValue)
                                        .summonFont(.subheadline, weight: isCurrent ? .semibold : .regular)
                                    Spacer()
                                    Text(gauge.value.isEmpty ? (gauge.ring.map { "\(Int($0.rounded()))%" } ?? "—") : gauge.value)
                                        .summonFont(.caption, weight: .medium)
                                        .foregroundStyle(gauge.isLow ? SummonTheme.warn : modelTint)
                                }
                                .padding(.vertical, 6)
                                .padding(.horizontal, 10)
                                .background(isCurrent ? Color.primary.opacity(0.08) : Color.clear, in: RoundedRectangle(cornerRadius: 10))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                Divider()
                NavigationLink("模型与本机工具") { ModelSettingsView(embedded: true) }
            }
            .padding(24)
        }
        .background(SummonTheme.background)
        .navigationTitle("额度详情")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            if selectedID.isEmpty { selectedID = item["id"].stringValue }
        }
    }
}

private struct ModelChatRoleDef: Identifiable {
    let id: String
    let title: String
    let optionalFollowFast: Bool
}

private struct ModelEngineTierDef: Identifiable {
    let id: String
    let title: String
    let required: Bool
}

private let modelChatRoleDefs: [ModelChatRoleDef] = [
    ModelChatRoleDef(id: "fast_read", title: "快读", optionalFollowFast: false),
    ModelChatRoleDef(id: "task_observer", title: "任务监督", optionalFollowFast: true),
    ModelChatRoleDef(id: "conversation", title: "主对话", optionalFollowFast: false),
    ModelChatRoleDef(id: "pi_session", title: "独立 Pi", optionalFollowFast: false),
]

private let modelEngineTierDefs: [ModelEngineTierDef] = [
    ModelEngineTierDef(id: "standard", title: "常规", required: true),
    ModelEngineTierDef(id: "deep", title: "深度", required: false),
    ModelEngineTierDef(id: "fast", title: "轻量", required: false),
]

private func sortSwiftEngines(_ items: [SummonJSONValue]) -> [SummonJSONValue] {
    let order = ["agy", "codex", "opencode", "claude-code", "grok-build"]
    func rank(_ id: String) -> Int { order.firstIndex(of: id) ?? order.count }
    return items.sorted { a, b in
        let aAvail = a["available"].bool == true
        let bAvail = b["available"].bool == true
        if aAvail != bAvail { return aAvail }
        let aInst = a["installed"].bool == true
        let bInst = b["installed"].bool == true
        if aInst != bInst { return aInst }
        let ra = rank(a["id"].stringValue), rb = rank(b["id"].stringValue)
        if ra != rb { return ra < rb }
        return a["id"].stringValue < b["id"].stringValue
    }
}

@MainActor struct ModelSettingsView: View {
    var embedded = false
    @Environment(SummonStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var data: SummonJSONValue = .null
    @State private var engines: [SummonJSONValue] = []
    @State private var discoveredTools: [SummonJSONValue] = []
    @State private var hostExperienceText = ""
    @State private var hostExperienceLoaded = false
    @State private var chatTab: String = "codex"
    @State private var draft: SummonJSONValue = .null
    @State private var login: SummonJSONValue = .null
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false

    private var entries: [SummonJSONValue] { data["connections"].array ?? [] }
    private var selected: SummonJSONValue { entries.first { $0["id"] == draft["id"] } ?? .null }
    private var enabledEngines: [SummonJSONValue] { data["enabledEngines"].array ?? [] }

    var body: some View {
        if embedded {
            formContent
                .navigationTitle("模型与本机工具")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) { Button("刷新") { run { try await store.refreshModelUsage(force: true); try await reload() } }.disabled(busy) }
                }
        } else {
            NavigationStack {
                formContent
                    .navigationTitle("模型与本机工具")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } }
                        ToolbarItem(placement: .topBarTrailing) { Button("刷新") { run { try await store.refreshModelUsage(force: true); try await reload() } }.disabled(busy) }
                    }
            }
        }
    }

    private var formContent: some View {
        let tanks = modelQuotaTanks(from: store.modelSummary)
        return Form {
            if let error { Section { Text(error).foregroundStyle(.orange) } }
            if let notice { Section { Text(notice).foregroundStyle(modelTint).summonFont(.caption) } }
            ForEach(Array(tanks.enumerated()), id: \.offset) { _, tank in
                let title = tank["label"].stringValue.isEmpty ? tank["name"].stringValue : tank["label"].stringValue
                Section(title.isEmpty ? "额度油箱" : title) { ModelUsageDetails(item: tank) }
            }
            routingSection
            chatSourcesSection
            if ["starting", "waiting"].contains(login["status"].stringValue) {
                Section("订阅授权") {
                    Text(login["userCode"].stringValue).summonFont(.title2).textSelection(.enabled)
                    if let url = URL(string: login["verificationUri"].stringValue), ["https", "http"].contains(url.scheme ?? "") {
                        Link("打开授权页面", destination: url)
                    }
                    Button("取消授权") {
                        run { login = try await store.request(path: "/api/model-settings/connections/\(component(login["id"]))/login", method: "DELETE") }
                    }
                }
            }
            if !login["error"].stringValue.isEmpty {
                Section { Text(login["error"].stringValue).foregroundStyle(.orange) }
            }
            workEnginesSection
            hostExperienceSection
        }
        .scrollContentBackground(.hidden)
        .task(id: store.protocolReady) {
            guard store.protocolReady else { return }
            do { try await reload() } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
        .task(id: login["id"].stringValue + login["status"].stringValue) { await pollLogin() }
    }

    @ViewBuilder
    private var routingSection: some View {
        let configured = entries.filter { $0["configured"].bool == true }
        if !configured.isEmpty || !enabledEngines.isEmpty {
            Section {
                Button("✨ AI 自动填写") {
                    run {
                        let res = try await store.request(path: "/api/model-settings/auto-recommend", method: "POST", body: .object(["apply": .bool(true)]))
                        data = res
                        notice = res["autoRecommendation"]["rationale"].string ?? "AI 已自动填写"
                        try await store.refreshModelUsage(force: false)
                    }
                }
                .disabled(busy)

                if !configured.isEmpty {
                    let routing = data["roleRouting"]
                    ForEach(modelChatRoleDefs) { role in
                        chatRoleRow(key: role.id, title: role.title, optionalFollowFast: role.optionalFollowFast, routing: routing, configured: configured)
                    }
                }

                ForEach(Array(enabledEngines.enumerated()), id: \.offset) { _, eng in
                    engineTierRows(eng: eng)
                }
            } header: {
                Text("模型分配")
            } footer: {
                Text("聊天角色用于群聊与快读；工作引擎分档用于后台写代码与工程任务。")
            }
        }
    }

    @ViewBuilder
    private func chatRoleRow(key: String, title: String, optionalFollowFast: Bool, routing: SummonJSONValue, configured: [SummonJSONValue]) -> some View {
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
                        data = try await store.request(path: "/api/model-settings/routing", method: "POST", body: .object(["roleRouting": .object(next), "merge": .bool(true)]))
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
                        data = try await store.request(path: "/api/model-settings/routing", method: "POST", body: .object(["roleRouting": .object(next), "merge": .bool(true)]))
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

    @ViewBuilder
    private func engineTierRows(eng: SummonJSONValue) -> some View {
        let engID = eng["id"].stringValue
        let engName = eng["name"].stringValue
        let models = eng["models"].array ?? []
        let tiers = eng["tiers"]
        ForEach(modelEngineTierDefs) { tier in
            let tierKey = tier.id
            let tierTitle = tier.title
            let required = tier.required
            let currentModel = tiers[tierKey]["model"].stringValue
            let currentEffort = tiers[tierKey]["effort"].stringValue
            let labelText = currentModel.isEmpty ? "不启用" : (currentEffort.isEmpty ? currentModel : "\(currentModel) (\(currentEffort))")
            Menu {
                if !required {
                    Button("不启用") {
                        run {
                            data = try await store.request(
                                path: "/api/model-settings/routing",
                                method: "POST",
                                body: .object([
                                    "engineRouting": .object([engID: .object([tierKey: .null])]),
                                    "merge": .bool(true),
                                ])
                            )
                        }
                    }
                }
                ForEach(Array(models.enumerated()), id: \.offset) { _, m in
                    let mid = m["id"].stringValue
                    let mname = m["name"].string ?? mid
                    Button(mname) {
                        run {
                            let effort = currentEffort.isEmpty ? (tierKey == "deep" ? "xhigh" : tierKey == "fast" ? "low" : "high") : currentEffort
                            data = try await store.request(
                                path: "/api/model-settings/routing",
                                method: "POST",
                                body: .object([
                                    "engineRouting": .object([
                                        engID: .object([
                                            tierKey: .object([
                                                "model": .string(mid),
                                                "effort": .string(effort),
                                            ]),
                                        ]),
                                    ]),
                                    "merge": .bool(true),
                                ])
                            )
                        }
                    }
                }
            } label: {
                HStack {
                    Text("\(engName) · \(tierTitle)").foregroundStyle(.primary)
                    Spacer()
                    Text(labelText).summonFont(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .disabled(busy || models.isEmpty)
        }
    }

    private var chatSourcesSection: some View {
        Section {
            Picker("聊天模型来源", selection: $chatTab) {
                Text("Codex 订阅").tag("codex")
                Text("Grok 订阅").tag("grok")
                Text("通用 API").tag("api")
            }
            .pickerStyle(.segmented)
            .onChange(of: chatTab) { _, nextKind in
                selectDraftForTab(nextKind)
                login = .null
                notice = nil
            }

            if chatTab == "api" {
                apiConnectionsContent
            } else {
                subscriptionContent(kind: chatTab)
            }
        } header: {
            Text("聊天模型来源（仅用于聊天与快读）")
        }
    }

    @ViewBuilder
    private func subscriptionContent(kind: String) -> some View {
        let label = kind == "codex" ? "Codex" : "Grok"
        let list = entries.filter { $0["kind"].stringValue == kind }
        let localAvailable = (data["localSubscriptions"]["sources"].array ?? []).contains { $0["kind"].stringValue == kind && $0["available"].bool == true }
        let hasLocalConn = list.contains { $0["authMode"].stringValue == "\(kind)-local" }

        if list.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text(localAvailable ? "检测到服务器本机已登录 \(label) 订阅" : "尚未接入 \(label) 订阅")
                    .summonFont(.subheadline)
                Text(localAvailable ? "可直接复用本机登录态，或改用网页设备码授权其他账号。" : "点击下方按钮通过网页设备码完成授权。")
                    .summonFont(.caption)
                    .foregroundStyle(.secondary)
            }
            if localAvailable {
                Button("一键导入本机 \(label)") {
                    run {
                        data = try await store.request(path: "/api/model-settings/local/import", method: "POST", body: .object(["kind": .string(kind)]))
                        draft = entries.first { $0["id"].stringValue == data["importedId"].stringValue } ?? .null
                        notice = "已导入本机 \(label) 订阅"
                        try await store.refreshModelUsage(force: true)
                    }
                }
                .disabled(busy)
            }
            Button(localAvailable ? "网页授权其他账号" : "网页授权 \(label) 订阅") {
                run { try await quickStartOAuth(kind: kind) }
            }
            .disabled(busy)
        } else {
            let activeConn = list.first { $0["id"] == draft["id"] } ?? list[0]
            let isLocal = activeConn["authMode"].stringValue == "\(kind)-local"
            if list.count > 1 {
                ForEach(Array(list.enumerated()), id: \.offset) { _, item in
                    Button { draft = item; login = .null } label: {
                        HStack {
                            Text(item["name"].stringValue).foregroundStyle(.primary)
                            Spacer()
                            if item["active"].bool == true { Text("默认").summonFont(.caption).foregroundStyle(modelTint) }
                            if item["id"] == activeConn["id"] { Image(systemName: "checkmark").foregroundStyle(modelTint) }
                        }
                    }
                }
            }
            HStack(spacing: 12) {
                ModelBrandImage(item: activeConn, size: 22)
                VStack(alignment: .leading, spacing: 3) {
                    Text(activeConn["name"].stringValue).summonFont(.subheadline)
                    Text(activeConn["identity"].string ?? (isLocal ? "本机登录复用" : "网页订阅授权"))
                        .summonFont(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Text(activeConn["active"].bool == true ? "默认" : (activeConn["configured"].bool == true ? "已连接" : "待授权"))
                    .summonFont(.caption)
                    .foregroundStyle(activeConn["configured"].bool == true ? modelTint : .orange)
            }
            if isLocal {
                Button("重新同步本机 \(label)") {
                    run {
                        data = try await store.request(path: "/api/model-settings/local/import", method: "POST", body: .object(["kind": .string(kind)]))
                        draft = entries.first { $0["id"].stringValue == data["importedId"].stringValue } ?? activeConn
                        notice = "已同步本机 \(label) 登录"
                        try await store.refreshModelUsage(force: true)
                    }
                }
                .disabled(busy)
            } else {
                Button(activeConn["configured"].bool == true ? "重新授权" : "开始授权") {
                    run { login = try await store.request(path: "/api/model-settings/connections/\(component(activeConn["id"]))/login", method: "POST", body: .object([:])) }
                }
                .disabled(busy)
            }
            if activeConn["configured"].bool == true {
                Button("测试连通") {
                    run {
                        let res = try await store.request(path: "/api/model-settings/connections/\(component(activeConn["id"]))/test", method: "POST", body: .object([:]))
                        let ms = res["latencyMs"].int ?? 0
                        notice = "连通正常（\(ms)ms）"
                    }
                }
                .disabled(busy)
            }
            let isDefault = activeConn["active"].bool == true
            Button(isDefault ? "取消默认" : "设为默认") {
                run {
                    data = try await store.request(path: "/api/model-settings/active", method: "POST", body: .object(["id": isDefault ? .null : activeConn["id"]]))
                    try await store.refreshModelUsage(force: true)
                }
            }
            .disabled(busy)
            if localAvailable && !hasLocalConn {
                Button("导入本机 \(label)") {
                    run {
                        data = try await store.request(path: "/api/model-settings/local/import", method: "POST", body: .object(["kind": .string(kind)]))
                        draft = entries.first { $0["id"].stringValue == data["importedId"].stringValue } ?? activeConn
                        try await store.refreshModelUsage(force: true)
                    }
                }
                .disabled(busy)
            }
            Button("授权其他账号") {
                run { try await quickStartOAuth(kind: kind) }
            }
            .disabled(busy)
            if !isDefault {
                Button("移除此连接", role: .destructive) {
                    run {
                        data = try await store.request(path: "/api/model-settings/connections/\(component(activeConn["id"]))", method: "DELETE")
                        selectDraftForTab(kind)
                        try await store.refreshModelUsage(force: true)
                    }
                }
                .disabled(busy)
            }
            ModelConnectionAdvancedFields(entry: activeConn, selected: activeConn, presets: data["presets"].array ?? [], busy: busy,
                save: { payload in run { try await save(payload) } },
                discover: { try await store.request(path: "/api/model-settings/connections/\(component(activeConn["id"]))/models?discover=1")["models"].array ?? [] })
                .id("sub-\(activeConn["id"].stringValue)-\(activeConn["model"].stringValue)")
        }
    }

    @ViewBuilder
    private var apiConnectionsContent: some View {
        let list = entries.filter { $0["kind"].stringValue == "api" }
        if !list.isEmpty {
            ForEach(Array(list.enumerated()), id: \.offset) { _, item in
                Button { draft = item; login = .null } label: {
                    HStack(spacing: 10) {
                        ModelBrandImage(item: item, size: 20)
                        Text(item["name"].stringValue).foregroundStyle(.primary)
                        Spacer()
                        if item["active"].bool == true { Text("默认").summonFont(.caption).foregroundStyle(modelTint) }
                        if item["configured"].bool == false { Text("缺 Key").summonFont(.caption).foregroundStyle(.orange) }
                        if item["id"] == draft["id"] { Image(systemName: "checkmark").foregroundStyle(modelTint) }
                    }
                }
            }
            Button("+ 新增 API") {
                draft = .object(["kind": .string("api"), "name": .string(""), "provider": .string("openai-compatible"), "api": .string("openai-completions"), "baseUrl": .string(""), "model": .string("")])
                login = .null
            }
            .disabled(busy)
        }
        let apiDraft = draft["kind"].stringValue == "api" ? draft : .object(["kind": .string("api"), "name": .string(""), "provider": .string("openai-compatible"), "api": .string("openai-completions"), "baseUrl": .string(""), "model": .string("")])
        let apiSelected = list.first { $0["id"] == apiDraft["id"] } ?? .null
        ModelApiCompactForm(entry: apiDraft, selected: apiSelected, presets: data["presets"].array ?? [], busy: busy,
            save: { payload in run { try await save(payload) } },
            test: {
                run {
                    let res = try await store.request(path: "/api/model-settings/connections/\(component(apiSelected["id"]))/test", method: "POST", body: .object([:]))
                    let ms = res["latencyMs"].int ?? 0
                    notice = "连通正常（\(ms)ms）"
                }
            },
            setDefault: { id in
                run {
                    data = try await store.request(path: "/api/model-settings/active", method: "POST", body: .object(["id": id]))
                    try await store.refreshModelUsage(force: true)
                }
            },
            remove: {
                run {
                    data = try await store.request(path: "/api/model-settings/connections/\(component(apiSelected["id"]))", method: "DELETE")
                    selectDraftForTab("api")
                    try await store.refreshModelUsage(force: true)
                }
            },
            discover: { try await store.request(path: "/api/model-settings/connections/\(component(apiSelected["id"]))/models?discover=1")["models"].array ?? [] })
            .id("api-\(apiDraft["id"].stringValue)-\(apiSelected["configured"].bool == true)")
    }

    private var workEnginesSection: some View {
        Section {
            let sorted = sortSwiftEngines(engines)
            if sorted.isEmpty {
                Text("暂未检测到本机工具").foregroundStyle(.secondary).summonFont(.caption)
            }
            ForEach(Array(sorted.enumerated()), id: \.offset) { _, eng in
                let engID = eng["id"].stringValue
                let engName = eng["name"].stringValue
                let isEnabled = eng["enabled"].bool == true
                let isAvailable = eng["available"].bool == true
                let runtimeError = eng["runtime_error"].stringValue
                let staminaText = eng["stamina"]["text"].stringValue
                let isCooling = eng["cooldown"]["until"].string != nil && (SummonDate.parse(eng["cooldown"]["until"].string)?.timeIntervalSinceNow ?? 0) > 0
                let statusText: String = {
                    if isCooling { return "冷却剩 \(modelCooldownShort(eng["cooldown"]))" }
                    if isAvailable {
                        if !staminaText.isEmpty && staminaText != "ready" {
                            return staminaText.replacingOccurrences(of: "ready · ", with: "")
                        }
                        return "已就绪"
                    }
                    if !isEnabled { return "已停用" }
                    return !runtimeError.isEmpty ? "需重新认证" : "未检测到 CLI"
                }()
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 10) {
                        ModelBrandImage(item: .object(["role": .string("executor"), "id": .string(engID), "kind": .string(engID)]), size: 22)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(engName).summonFont(.subheadline)
                            Text(statusText).summonFont(.caption).foregroundStyle(isCooling ? SummonTheme.warn : (isAvailable ? modelTint : .secondary))
                        }
                        Spacer()
                        Menu("操作") {
                            Button(isEnabled ? "停用" : "启用") {
                                run {
                                    _ = try await store.request(path: "/api/engines/\(SummonAPIClient.component(engID))", method: "PATCH", body: .object(["enabled": .bool(!isEnabled)]))
                                    try await reload()
                                    notice = isEnabled ? "已停用 \(engName)" : "已启用 \(engName)"
                                }
                            }
                            Button("自检") {
                                run {
                                    _ = try await store.request(path: "/api/engines/\(SummonAPIClient.component(engID))/check", method: "POST", body: .object(["wake": .bool(true)]))
                                    notice = "已通知 Summon 主控自检 \(engName)"
                                }
                            }
                        }
                        .disabled(busy)
                    }
                    if !runtimeError.isEmpty {
                        Text(runtimeError).summonFont(.caption).foregroundStyle(.orange)
                    }
                }
                .padding(.vertical, 2)
            }
            if !discoveredTools.isEmpty {
                let names = discoveredTools.prefix(12).compactMap { $0["name"].string ?? $0["id"].string }.joined(separator: " · ")
                if !names.isEmpty {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("本机轻感知入口").summonFont(.caption).foregroundStyle(.secondary)
                        Text(names).summonFont(.caption).foregroundStyle(.primary)
                    }
                }
            }
            Button("重新检测本机工具") {
                run { try await reload(); notice = "已重新检测本机工具" }
            }
            .disabled(busy)
        } header: {
            Text("本机工具（全工具平权）")
        } footer: {
            Text("所有已启用的本机工具平等协作（不设固定主引擎），Summon 根据实时余量、能力与下方活习惯自然选工具与续接会话。")
        }
    }

    private var hostExperienceSection: some View {
        Section {
            TextEditor(text: $hostExperienceText)
                .frame(minHeight: 110)
                .summonFont(.footnote)
                .disabled(busy || !hostExperienceLoaded)
            Button("保存本机活习惯") {
                run {
                    let saved = try await store.request(path: "/api/host-experience", method: "PUT", body: .object(["content": .string(hostExperienceText)]))
                    hostExperienceText = saved["content"].stringValue
                    notice = hostExperienceText.isEmpty ? "本机活习惯已清空" : "本机活习惯已保存（Bot 与工作工具同步生效）"
                }
            }
            .disabled(busy || !hostExperienceLoaded)
        } header: {
            Text("本机活习惯（host-experience.md）")
        } footer: {
            Text("用自然语言记录工具取向、套餐原则与本机实操避坑；Bot 与所有工作工具共读，随时可手改。")
        }
    }

    private func component(_ value: SummonJSONValue) -> String { SummonAPIClient.component(value.stringValue) }

    private func selectDraftForTab(_ kind: String) {
        let list = entries.filter { $0["kind"].stringValue == kind }
        if let chosen = list.first(where: { $0["active"].bool == true }) ?? list.first {
            draft = chosen
        } else if kind == "api" {
            draft = .object(["kind": .string("api"), "name": .string(""), "provider": .string("openai-compatible"), "api": .string("openai-completions"), "baseUrl": .string(""), "model": .string("")])
        } else {
            draft = .null
        }
    }

    private func run(_ action: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        Task {
            busy = true; error = nil
            defer { busy = false }
            do { try await action() } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
    }

    private func reloadEnginesOnly() async throws {
        if let res = try? await store.request(path: "/api/engines") {
            if let items = res["items"].array { engines = items }
            if let discovered = res["discovered"].array { discoveredTools = discovered }
        }
        if let exp = try? await store.request(path: "/api/host-experience") {
            hostExperienceText = exp["content"].stringValue
            hostExperienceLoaded = true
        } else {
            hostExperienceLoaded = true
        }
    }

    private func reload() async throws {
        data = try await store.request(path: "/api/model-settings")
        try await reloadEnginesOnly()
        if draft.object == nil {
            if let active = entries.first(where: { $0["active"].bool == true }) ?? entries.first {
                chatTab = active["kind"].stringValue.isEmpty ? "api" : active["kind"].stringValue
                draft = active
            } else {
                let local = data["localSubscriptions"]["sources"].array ?? []
                if local.contains(where: { $0["kind"].stringValue == "codex" && $0["available"].bool == true }) { chatTab = "codex" }
                else if local.contains(where: { $0["kind"].stringValue == "grok" && $0["available"].bool == true }) { chatTab = "grok" }
                else { chatTab = "api" }
                selectDraftForTab(chatTab)
            }
        } else if let currentID = draft["id"].string, let refreshed = entries.first(where: { $0["id"].string == currentID }) {
            draft = refreshed
        }
        try await store.refreshModelUsage()
    }

    private func quickStartOAuth(kind: String) async throws {
        let count = entries.filter { $0["kind"].stringValue == kind }.count
        let baseName = kind == "codex" ? "Codex 订阅" : "Grok 订阅"
        let name = count > 0 ? "\(baseName) \(count + 1)" : baseName
        let defaultModel = kind == "codex" ? "gpt-6.1-terra" : "grok-4.7"
        try await save(.object(["kind": .string(kind), "name": .string(name), "model": .string(defaultModel)]))
    }

    private func save(_ payload: SummonJSONValue) async throws {
        let ids = Set(entries.map { $0["id"].stringValue })
        data = try await store.request(path: "/api/model-settings/connections", method: "POST", body: payload)
        guard let entry = entries.first(where: { payload["id"].string != nil ? $0["id"] == payload["id"] : !ids.contains($0["id"].stringValue) }) else { return }
        chatTab = entry["kind"].stringValue.isEmpty ? chatTab : entry["kind"].stringValue
        draft = entry
        if entry["kind"].stringValue != "api", entry["configured"].bool != true {
            login = try await store.request(path: "/api/model-settings/connections/\(component(entry["id"]))/login", method: "POST", body: .object([:]))
        } else {
            notice = "已保存"
        }
        try await store.refreshModelUsage(force: true)
    }

    private func pollLogin() async {
        guard ["starting", "waiting"].contains(login["status"].stringValue) else { return }
        do {
            while !Task.isCancelled {
                try await Task.sleep(for: .seconds(2))
                let result = try await store.request(path: "/api/model-settings/connections/\(component(login["id"]))/login")
                login = result
                if !["starting", "waiting"].contains(result["status"].stringValue) {
                    if result["status"].stringValue == "completed" {
                        try await reload()
                        notice = "订阅已连接"
                    }
                    break
                }
            }
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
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

@MainActor private struct ModelConnectionAdvancedFields: View {
    let entry: SummonJSONValue
    let selected: SummonJSONValue
    let presets: [SummonJSONValue]
    let busy: Bool
    let save: (SummonJSONValue) -> Void
    let discover: () async throws -> [SummonJSONValue]
    @State private var fields: [String: SummonJSONValue] = [:]
    @State private var choices: [SummonJSONValue] = []
    @State private var error: String?

    private func binding(_ key: String) -> Binding<String> {
        Binding(get: { fields[key]?.stringValue ?? "" }, set: { fields[key] = .string($0) })
    }

    var body: some View {
        DisclosureGroup("更多设置（名称、兜底模型与上下文）") {
            TextField("连接名称", text: binding("name"))
            TextField("默认兜底模型 ID", text: binding("model")).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("拉取模型目录") {
                Task { do { choices = try await discover() } catch { self.error = error.localizedDescription } }
            }
            if !choices.isEmpty {
                Menu("选择模型") {
                    ForEach(Array(choices.enumerated()), id: \.offset) { _, choice in
                        Button(choice["name"].string ?? choice["id"].stringValue) { fields["model"] = choice["id"] }
                    }
                }
            }
            ModelThinkingField(label: "思考强度", defaultLabel: "默认", suggestions: selected["thinkingLevels"].array, value: binding("thinkingLevel"))
            TextField("上下文上限 · Token", text: binding("contextWindow"), prompt: Text("默认")).keyboardType(.numberPad)
            TextField("输出上限 · Token", text: binding("maxTokens"), prompt: Text("默认")).keyboardType(.numberPad)
            if let error { Text(error).foregroundStyle(.orange) }
            Button("保存修改") {
                var payload = fields
                for key in ["usage", "identity", "configured", "active", "effectiveBudget", "thinkingLevels", "effectivePurposes", "availableModels"] { payload.removeValue(forKey: key) }
                let level = fields["thinkingLevel"]?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                payload["thinkingLevel"] = level.isEmpty ? .null : .string(level)
                save(.object(payload))
            }
            .disabled(busy)
        }
        .onAppear { fields = entry.object ?? [:] }
    }
}

@MainActor private struct ModelApiCompactForm: View {
    let entry: SummonJSONValue
    let selected: SummonJSONValue
    let presets: [SummonJSONValue]
    let busy: Bool
    let save: (SummonJSONValue) -> Void
    let test: () -> Void
    let setDefault: (SummonJSONValue) -> Void
    let remove: () -> Void
    let discover: () async throws -> [SummonJSONValue]
    @State private var fields: [String: SummonJSONValue] = [:]
    @State private var choices: [SummonJSONValue] = []
    @State private var error: String?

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
    private func binding(_ key: String) -> Binding<String> {
        Binding(get: { fields[key]?.stringValue ?? "" }, set: { fields[key] = .string($0) })
    }

    var body: some View {
        Group {
            Menu("快速填入服务商预设") {
                ForEach(Array(presets.enumerated()), id: \.offset) { _, preset in
                    Button(preset["id"].stringValue == "openai-compatible" ? "自定义" : preset["name"].stringValue) {
                        fields["provider"] = preset["id"]
                        fields["baseUrl"] = preset["baseUrl"]
                        fields["api"] = preset["api"]
                        if preset["id"].stringValue != "openai-compatible" {
                            fields["name"] = preset["name"]
                        }
                        if let firstModel = preset["models"].array?.first?["id"] {
                            fields["model"] = firstModel
                        }
                        choices = []
                    }
                }
            }
            TextField("名称", text: binding("name"), prompt: Text("例如 DeepSeek / 我的中转站"))
            Picker("API 格式", selection: binding("api")) {
                Text("OpenAI Chat Completions").tag("openai-completions")
                Text("OpenAI Responses").tag("openai-responses")
                Text("Anthropic Messages").tag("anthropic-messages")
            }
            TextField("API 地址", text: binding("baseUrl"), prompt: Text("https://api.example.com/v1"))
                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
            SecureField(selected["configured"].bool == true ? "API Key（留空保留）" : "API Key", text: binding("apiKey"))
                .textInputAutocapitalization(.never).autocorrectionDisabled()

            DisclosureGroup("更多设置（默认模型、思考深度与余额）") {
                TextField("默认模型 ID（留空自动探测）", text: binding("model")).textInputAutocapitalization(.never).autocorrectionDisabled()
                if selected.object != nil {
                    Button("拉取模型目录") {
                        Task { do { choices = try await discover() } catch { self.error = error.localizedDescription } }
                    }
                }
                if !modelChoices.isEmpty {
                    Menu("选择模型") {
                        ForEach(Array(modelChoices.enumerated()), id: \.offset) { _, choice in
                            Button(choice["name"].string ?? choice["id"].stringValue) { fields["model"] = choice["id"] }
                        }
                    }
                }
                ModelThinkingField(label: "思考强度", defaultLabel: "默认", suggestions: thinkingLevels, value: binding("thinkingLevel"))
                TextField("服务商 ID", text: binding("provider")).textInputAutocapitalization(.never).autocorrectionDisabled()
                Toggle("无需 API Key（本机 Ollama 等）", isOn: Binding(get: { fields["allowNoKey"]?.bool == true }, set: { fields["allowNoKey"] = .bool($0) }))
                TextField("上下文上限 · Token", text: binding("contextWindow"), prompt: Text("默认")).keyboardType(.numberPad)
                TextField("输出上限 · Token", text: binding("maxTokens"), prompt: Text("默认")).keyboardType(.numberPad)
                TextField("余额查询路径（可选）", text: binding("balancePath")).textInputAutocapitalization(.never)
                TextField("余额 JSON 字段（可选）", text: binding("balanceField")).textInputAutocapitalization(.never)
                TextField("余额币种（默认 USD）", text: binding("balanceCurrency"))
            }

            if let error { Text(error).foregroundStyle(.orange) }
            Button(busy ? "正在保存…" : (selected.object != nil ? "保存" : "保存 API")) {
                var payload = fields
                payload["kind"] = .string("api")
                for key in ["usage", "identity", "configured", "active", "effectiveBudget", "thinkingLevels", "effectivePurposes", "availableModels"] { payload.removeValue(forKey: key) }
                for key in ["contextWindow", "maxTokens"] { payload[key] = fields[key] ?? .null }
                let level = fields["thinkingLevel"]?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                payload["thinkingLevel"] = level.isEmpty ? .null : .string(level)
                save(.object(payload))
            }
            if let id = selected["id"].string {
                if selected["configured"].bool == true {
                    Button("测试连通", action: test)
                }
                let isDefault = selected["active"].bool == true
                Button(isDefault ? "取消默认" : "设为默认") { setDefault(isDefault ? .null : .string(id)) }
                if !isDefault { Button("移除此连接", role: .destructive, action: remove) }
            }
        }
        .disabled(busy)
        .onAppear {
            fields = entry.object ?? [:]
            fields["apiKey"] = .string("")
            if fields["provider"] == nil { fields["provider"] = .string("openai-compatible") }
            if fields["api"] == nil { fields["api"] = .string("openai-completions") }
        }
    }
}
