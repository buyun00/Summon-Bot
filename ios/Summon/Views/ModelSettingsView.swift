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
        let engineIDs = (item["engineIds"].array ?? []).map { $0.stringValue.lowercased() }
        let brandHint = "\(item["brand"].stringValue) \(item["shortLabel"].stringValue) \(item["kind"].stringValue) \(item["id"].stringValue) \(engineIDs.joined(separator: " "))".lowercased()
        if brandHint.contains("opencode") || item["brand"].stringValue.lowercased() == "go" || item["shortLabel"].stringValue.lowercased() == "go" { return "opencode" }
        if brandHint.contains("agy") || brandHint.contains("antigravity") { return "gemini" }
        if item["role"].stringValue == "executor" || (!engineIDs.isEmpty && (item["connectionIds"].array ?? []).isEmpty) {
            if brandHint.contains("codex") { return "codex" }
            if brandHint.contains("claude") { return "claudecode" }
            if brandHint.contains("grok") { return "grok" }
            if brandHint.contains("opencode") { return "opencode" }
        }
        let model = item["model"].stringValue.lowercased()
        for rule in catalog["models"].array ?? [] { let pair = rule.array ?? []; if pair.count == 2, model.range(of: pair[0].stringValue, options: .regularExpression) != nil { return pair[1].stringValue } }
        for key in ["brand", "shortLabel", "provider", "kind"] { if let id = catalog["aliases"][item[key].stringValue.lowercased()].string { return id } }
        let host = URL(string: item["baseUrl"].stringValue)?.host?.lowercased() ?? ""
        for rule in catalog["hosts"].array ?? [] { let pair = rule.array ?? []; if pair.count == 2, host == pair[0].stringValue || host.hasSuffix(".\(pair[0].stringValue)") { return pair[1].stringValue } }
        return "ai"
    }
}
private struct ModelBrandImage: View {
    let item: SummonJSONValue
    var size: CGFloat = 24
    var tint: Color = modelTint
    var body: some View { Image("AI-\(ModelBrandLibrary.brand(item))").resizable().renderingMode(.template).scaledToFit().foregroundStyle(tint).frame(width: size, height: size) }
}
private func modelWindowDuration(_ window: SummonJSONValue) -> Int? {
    if let minutes = window["durationMinutes"].int { return minutes }
    let name = window["name"].stringValue
    if name.range(of: "每周|周额|week", options: [.regularExpression, .caseInsensitive]) != nil { return 10080 }
    if name.range(of: "5\\s*小时|5\\s*hour", options: [.regularExpression, .caseInsensitive]) != nil { return 300 }
    if name.range(of: "每日|day|daily", options: [.regularExpression, .caseInsensitive]) != nil { return 1440 }
    if name.range(of: "每月|month", options: [.regularExpression, .caseInsensitive]) != nil { return 43200 }
    return nil
}
private func modelWindowShortTag(_ window: SummonJSONValue) -> String {
    switch modelWindowDuration(window) {
    case 300: return "5h"
    case 10080: return "周"
    case 1440: return "日"
    case 43200: return "月"
    default: return "余"
    }
}
func modelTankDisplayLabel(_ tank: SummonJSONValue) -> String {
    for key in ["shortLabel", "brand", "label", "name"] {
        let value = tank[key].stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if !value.isEmpty { return value }
    }
    return "额度"
}
func modelQuotaTanks(from summary: SummonJSONValue) -> [SummonJSONValue] {
    if let tanks = summary["tanks"].array, !tanks.isEmpty { return tanks }
    if summary["chat"].object != nil { return [summary["chat"]] }
    return []
}
struct ModelSidebarSlot {
    let tank: SummonJSONValue
    let roleLabel: String
}
func modelQuotaSidebarSlots(from summary: SummonJSONValue) -> [ModelSidebarSlot] {
    let tanks = modelQuotaTanks(from: summary)
    guard !tanks.isEmpty else { return [] }
    if let rawSlots = summary["sidebarSlots"].array, !rawSlots.isEmpty {
        var resolved: [ModelSidebarSlot] = []
        for entry in rawSlots {
            let tid = entry["tankId"].stringValue
            if let match = tanks.first(where: { $0["id"].stringValue == tid }) {
                resolved.append(ModelSidebarSlot(tank: match, roleLabel: entry["roleLabel"].stringValue))
            }
            if resolved.count >= 2 { break }
        }
        if !resolved.isEmpty { return resolved }
    }
    return Array(tanks.prefix(2)).enumerated().map { idx, tank in
        let role = !tank["sidebarRole"].stringValue.isEmpty
            ? tank["sidebarRole"].stringValue
            : (idx == 0 && !(tank["connectionIds"].array ?? []).isEmpty ? "聊天" : (!(tank["engineIds"].array ?? []).isEmpty ? "主引擎" : ""))
        return ModelSidebarSlot(tank: tank, roleLabel: role)
    }
}

private func modelCooldownShort(_ cooldown: SummonJSONValue) -> String {
    if let until = SummonDate.parse(cooldown["until"].string) {
        let mins = max(1, Int(ceil(until.timeIntervalSinceNow / 60)))
        if mins < 60 { return "\(mins)m" }
        let h = mins / 60, m = mins % 60
        return m > 0 ? "\(h)h\(m)m" : "\(h)h"
    }
    if let remMs = cooldown["remaining_ms"].modelNumber, remMs > 0 {
        let mins = max(1, Int(ceil(remMs / 60000)))
        if mins < 60 { return "\(mins)m" }
        let h = mins / 60, m = mins % 60
        return m > 0 ? "\(h)h\(m)m" : "\(h)h"
    }
    return "冷却中"
}

private struct ModelCardMetrics {
    var isCooldown = false
    var cooldownText = ""
    var isBalance = false
    var balanceText = ""
    var isLoading = false
    var isError = false
    var fiveHourPercent: Double?
    var weeklyPercent: Double?
    var singlePercent: Double?
    var singleTag = "余"
    var isLow = false
    var isStale = false

    init(_ item: SummonJSONValue) {
        let usage = item["usage"]
        let status = item["status"].stringValue.isEmpty ? usage["status"].stringValue : item["status"].stringValue
        isStale = item["stale"].bool == true || usage["stale"].bool == true

        let hasCooldown = status == "cooling_down"
            || item["kind"].stringValue == "cooldown"
            || ((SummonDate.parse(item["cooldown"]["until"].string)?.timeIntervalSinceNow ?? 0) > 0)
        if hasCooldown {
            isCooldown = true
            isLow = true
            cooldownText = modelCooldownShort(item["cooldown"])
            return
        }

        let windows = (usage["windows"].array ?? []).filter { $0["remainingPercent"].modelNumber != nil }
        let primaryPool = windows.filter { ["primary", "codex"].contains($0["limitId"].stringValue) }
        let primary = primaryPool.isEmpty ? windows : primaryPool
        let weekly = primary.first { modelWindowDuration($0) == 10080 }
        let fiveHour = primary.first { modelWindowDuration($0) == 300 }
        let money = (usage["balances"].array ?? []) + (usage["balance"].object != nil ? [usage["balance"]] : [])
        let balanceStr: String = {
            if !item["balanceLabel"].stringValue.isEmpty { return item["balanceLabel"].stringValue }
            if let preferred = money.first(where: { ($0["amount"].modelNumber ?? 0) > 0 }) ?? money.first { return modelMoney(preferred) }
            return ""
        }()

        if status == "loading" && windows.isEmpty && balanceStr.isEmpty {
            isLoading = true
            return
        }
        if item["kind"].stringValue == "balance" || (windows.isEmpty && !balanceStr.isEmpty) {
            isBalance = true
            balanceText = balanceStr.isEmpty ? "余额" : balanceStr
            return
        }
        if status == "error" && windows.isEmpty && balanceStr.isEmpty {
            isError = true
            isLow = true
            return
        }
        if let fiveHour, let val = fiveHour["remainingPercent"].modelNumber {
            let clamped = min(100, max(0, val))
            fiveHourPercent = clamped
            if clamped <= 15 { isLow = true }
        }
        if let weekly, let val = weekly["remainingPercent"].modelNumber {
            let clamped = min(100, max(0, val))
            weeklyPercent = clamped
            if clamped <= 15 { isLow = true }
        }
        if fiveHourPercent == nil && weeklyPercent == nil {
            if let only = primary.first, let val = only["remainingPercent"].modelNumber {
                let clamped = min(100, max(0, val))
                singlePercent = clamped
                singleTag = modelWindowShortTag(only)
                if clamped <= 15 { isLow = true }
            } else if let primaryPct = item["primaryPercent"].modelNumber {
                let clamped = min(100, max(0, primaryPct))
                singlePercent = clamped
                singleTag = "余"
                if clamped <= 15 { isLow = true }
            } else if status == "loading" || usage.object == nil {
                isLoading = true
            } else {
                isError = true
            }
        }
        if item["alert"].bool == true { isLow = true }
    }
}

private struct ModelMiniBar: View {
    let label: String
    let percent: Double
    var isWeekly = false
    var body: some View {
        let clamped = min(100, max(0, percent))
        let isLow = clamped <= 15
        let fillColor: Color = isLow ? SummonTheme.warn : (isWeekly ? modelTint.opacity(0.76) : modelTint)
        HStack(spacing: 4) {
            Text(label)
                .font(.system(size: 9.5, weight: .medium))
                .foregroundStyle(.secondary)
                .frame(width: 14, alignment: .leading)
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.primary.opacity(0.10))
                    Capsule().fill(fillColor).frame(width: geo.size.width * CGFloat(clamped / 100))
                }
            }
            .frame(height: 3.5)
            Text("\(Int(clamped.rounded()))%")
                .font(.system(size: 10, weight: .semibold).monospacedDigit())
                .foregroundStyle(isLow ? SummonTheme.warn : Color.primary.opacity(0.78))
                .frame(width: 26, alignment: .trailing)
                .lineLimit(1)
        }
    }
}

struct ModelQuotaCard: View {
    @Environment(\.colorScheme) private var colorScheme
    let item: SummonJSONValue
    var roleLabel: String = ""
    var isSelected: Bool = false
    var showsRolePill: Bool = false
    let action: () -> Void

    var body: some View {
        let m = ModelCardMetrics(item)
        let title = modelTankDisplayLabel(item)
        let cardBg = isSelected
            ? Color.primary.opacity(colorScheme == .dark ? 0.12 : 0.08)
            : (colorScheme == .dark ? Color.white.opacity(0.055) : Color.white.opacity(0.82))
        let borderColor = isSelected
            ? modelTint
            : (colorScheme == .dark ? Color.white.opacity(0.11) : Color.black.opacity(0.09))

        Button(action: action) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 4) {
                    ModelBrandImage(item: item, size: 13, tint: Color.primary.opacity(0.78))
                    Text(title)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Spacer(minLength: 2)
                    if !roleLabel.isEmpty {
                        if showsRolePill {
                            Text(roleLabel)
                                .font(.system(size: 9, weight: .semibold))
                                .foregroundStyle(modelTint)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(modelTint.opacity(0.14), in: Capsule())
                                .lineLimit(1)
                        } else {
                            Text(roleLabel)
                                .font(.system(size: 9, weight: .medium))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                }

                if m.isCooldown {
                    Text("冷却 \(m.cooldownText)")
                        .font(.system(size: 12, weight: .bold).monospacedDigit())
                        .foregroundStyle(.red)
                        .lineLimit(1)
                    Capsule().fill(Color.red.opacity(0.8)).frame(height: 3.5)
                } else if m.isLoading {
                    HStack(spacing: 5) {
                        ProgressView().controlSize(.mini).tint(modelTint)
                        Text("读取中…").font(.system(size: 10)).foregroundStyle(.secondary)
                    }.frame(minHeight: 24, alignment: .leading)
                } else if m.isBalance {
                    Text(m.balanceText)
                        .font(.system(size: 13.5, weight: .bold).monospacedDigit())
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Text("API 余额")
                        .font(.system(size: 9.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                } else if m.isError {
                    Text("暂不可用")
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                        .frame(minHeight: 24, alignment: .leading)
                } else if let h5 = m.fiveHourPercent, let wk = m.weeklyPercent {
                    VStack(spacing: 3.5) {
                        ModelMiniBar(label: "5h", percent: h5, isWeekly: false)
                        ModelMiniBar(label: "周", percent: wk, isWeekly: true)
                    }
                } else if let pct = m.fiveHourPercent ?? m.weeklyPercent ?? m.singlePercent {
                    let tag = m.fiveHourPercent != nil ? "5h" : (m.weeklyPercent != nil ? "周" : m.singleTag)
                    let low = pct <= 15
                    HStack(alignment: .firstTextBaseline, spacing: 3) {
                        Text("\(Int(pct.rounded()))%")
                            .font(.system(size: 13.5, weight: .bold).monospacedDigit())
                            .foregroundStyle(low ? SummonTheme.warn : .primary)
                        Text(tag).font(.system(size: 9.5)).foregroundStyle(.secondary)
                    }
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Color.primary.opacity(0.10))
                            Capsule().fill(low ? SummonTheme.warn : modelTint).frame(width: geo.size.width * CGFloat(pct / 100))
                        }
                    }.frame(height: 3.5)
                } else {
                    Text("已连接")
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                        .frame(minHeight: 24, alignment: .leading)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(cardBg, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(borderColor, lineWidth: isSelected ? 1.2 : 0.8))
            .opacity(m.isStale ? 0.72 : 1)
        }
        .buttonStyle(SummonPressStyle())
    }
}

private struct ModelUsageDetails: View {
    let item: SummonJSONValue
    var body: some View {
        let usage = item["usage"]
        let usesLabels: [String] = (item["uses"].array ?? []).compactMap { $0["label"].string }.filter { !$0.isEmpty }
        let titleText = item["name"].stringValue.isEmpty ? modelTankDisplayLabel(item) : item["name"].stringValue
        let identity = item["identity"].stringValue
        let subtitleParts = (usesLabels.isEmpty ? [] : [usesLabels.joined(separator: " · ")]) + (identity.isEmpty ? [] : [identity])
        let subtitle = subtitleParts.isEmpty ? item["model"].stringValue : subtitleParts.joined(separator: " · ")
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 11) {
                ModelBrandImage(item: item, size: 28)
                VStack(alignment: .leading, spacing: 3) {
                    Text(titleText).summonFont(.headline)
                    if !subtitle.isEmpty { Text(subtitle).summonFont(.caption).foregroundStyle(.secondary) }
                }
            }
            if let until = SummonDate.parse(item["cooldown"]["until"].string), until.timeIntervalSinceNow > 0 {
                Text("配额冷却中（剩余约 \(modelCooldownShort(item["cooldown"])) · 预计恢复：\(until.formatted(date: .abbreviated, time: .shortened))）")
                    .summonFont(.caption).foregroundStyle(.orange)
            }
            ForEach(Array(((usage["balances"].array ?? []) + (usage["balance"].object != nil ? [usage["balance"]] : [])).enumerated()), id: \.offset) { _, balance in Text(modelMoney(balance)).summonFont(.title2).foregroundStyle(modelTint) }
            ForEach(Array((usage["windows"].array ?? []).enumerated()), id: \.offset) { _, window in
                VStack(alignment: .leading, spacing: 6) {
                    HStack { Text(window["name"].stringValue); Spacer(); Text(window["remainingPercent"].modelNumber.map { "\(Int($0.rounded()))% 剩余" } ?? "—").foregroundStyle((window["remainingPercent"].modelNumber ?? 100) <= 15 ? SummonTheme.warn : modelTint) }.summonFont(.subheadline)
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
    @State private var refreshing = false

    private var liveTanks: [SummonJSONValue] {
        let current = modelQuotaTanks(from: store.modelSummary)
        return current.isEmpty ? allTanks : current
    }

    private var activeTank: SummonJSONValue {
        if !selectedID.isEmpty, let match = liveTanks.first(where: { $0["id"].stringValue == selectedID }) {
            return match
        }
        return liveTanks.first(where: { $0["id"].stringValue == item["id"].stringValue }) ?? item
    }

    var body: some View {
        if embedded {
            quotaContent
        } else {
            NavigationStack {
                quotaContent
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) {
                            Button {
                                guard !refreshing else { return }
                                refreshing = true
                                Task {
                                    try? await store.refreshModelUsage(force: true)
                                    refreshing = false
                                }
                            } label: {
                                if refreshing { ProgressView().controlSize(.small) }
                                else { Image(systemName: "arrow.clockwise") }
                            }.disabled(refreshing)
                        }
                        ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
                    }
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
            .presentationCornerRadius(28)
        }
    }

    private var quotaContent: some View {
        let tanks = liveTanks
        let columns = tanks.count <= 1
            ? [GridItem(.flexible())]
            : [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)]
        return ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if !tanks.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text("全部额度（\(tanks.count)）").summonFont(.caption).foregroundStyle(.secondary)
                            Spacer()
                            if embedded {
                                Button(refreshing ? "刷新中…" : "刷新") {
                                    guard !refreshing else { return }
                                    refreshing = true
                                    Task {
                                        try? await store.refreshModelUsage(force: true)
                                        refreshing = false
                                    }
                                }.summonFont(.caption).disabled(refreshing)
                            }
                        }
                        LazyVGrid(columns: columns, spacing: 8) {
                            ForEach(Array(tanks.enumerated()), id: \.offset) { _, tank in
                                let tid = tank["id"].stringValue
                                ModelQuotaCard(
                                    item: tank,
                                    roleLabel: tank["sidebarRole"].stringValue,
                                    isSelected: tid == activeTank["id"].stringValue,
                                    showsRolePill: true
                                ) {
                                    selectedID = tid
                                }
                            }
                        }
                    }
                    Divider()
                }
                ModelUsageDetails(item: activeTank)
                Divider()
                NavigationLink("模型与本机工具") { ModelSettingsView(embedded: true) }
            }
            .padding(20)
        }
        .background(SummonTheme.background)
        .navigationTitle("全部额度")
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

private struct ModelWorkStyleDef: Identifiable {
    let id: String
    let title: String
    let desc: String
}

private let modelWorkStyleDefs: [ModelWorkStyleDef] = [
    ModelWorkStyleDef(id: "balanced", title: "标准均衡（推荐）", desc: "主对话平衡档，独立 Pi 标准工作档"),
    ModelWorkStyleDef(id: "economy", title: "省流", desc: "主对话轻度思考，独立 Pi 平衡档"),
    ModelWorkStyleDef(id: "deep", title: "深度攻坚", desc: "主对话深度推理，独立 Pi 维持标准上限"),
]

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

private func isVisionUnsupported(_ conn: SummonJSONValue) -> Bool {
    conn["vision"]["status"].stringValue == "unsupported"
}

private func formatModelTestNotice(_ res: SummonJSONValue) -> (text: String, isWarning: Bool) {
    let ms = res["latencyMs"].int ?? 0
    let model = res["model"].stringValue
    let suffix = model.isEmpty ? "" : " (\(model))"
    switch res["vision"]["status"].stringValue {
    case "unsupported":
        return ("连通 \(ms)ms · 实测不支持看图，仅可用于快读/观察\(suffix)", true)
    case "supported":
        return ("连通 \(ms)ms · 支持看图\(suffix)", false)
    default:
        return ("连通正常（\(ms)ms）\(suffix)", false)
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
    @State private var hostExperienceSavedText = ""
    @State private var hostExperienceMtimeMs: Double?
    @State private var hostExperienceLoaded = false
    @State private var chatTab: String = "codex"
    @State private var draft: SummonJSONValue = .null
    @State private var login: SummonJSONValue = .null
    @State private var error: String?
    @State private var notice: String?
    @State private var noticeIsWarning = false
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
        let visionWarn = !data["chatVisionWarning"]["message"].stringValue.isEmpty
            ? data["chatVisionWarning"]["message"].stringValue
            : store.modelSummary["chatVisionWarning"]["message"].stringValue
        return Form {
            if let error { Section { Text(error).foregroundStyle(.orange) } }
            if !visionWarn.isEmpty {
                Section {
                    Label(visionWarn, systemImage: "exclamationmark.triangle.fill")
                        .summonFont(.caption)
                        .foregroundStyle(SummonTheme.warn)
                }
            }
            if let notice { Section { Text(notice).foregroundStyle(noticeIsWarning ? SummonTheme.warn : modelTint).summonFont(.caption) } }
            ForEach(Array(tanks.enumerated()), id: \.offset) { _, tank in
                Section(modelTankDisplayLabel(tank)) { ModelUsageDetails(item: tank) }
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
        .onChange(of: store.hostExperienceRevision) { _, _ in
            guard store.protocolReady else { return }
            Task { await reloadHostExperience(preserveDirty: true) }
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
                    let currentStyle = data["workStyle"].string ?? "balanced"
                    let currentStyleDef = modelWorkStyleDefs.first(where: { $0.id == currentStyle }) ?? modelWorkStyleDefs[0]
                    Menu {
                        ForEach(modelWorkStyleDefs) { style in
                            Button("\(style.title) · \(style.desc)") {
                                run {
                                    data = try await store.request(
                                        path: "/api/model-settings/routing",
                                        method: "POST",
                                        body: .object(["workStyle": .string(style.id), "merge": .bool(true)])
                                    )
                                }
                            }
                        }
                    } label: {
                        HStack {
                            Text("工作风格").foregroundStyle(.primary)
                            Spacer()
                            Text(currentStyleDef.title)
                                .summonFont(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                    .disabled(busy)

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
                let visionTag = (key == "conversation" || key == "pi_session") && isVisionUnsupported(conn) ? "（不支持看图）" : ""
                Button("\(cname) · \(cmodel)\(visionTag)") {
                    run {
                        var next = routing.object ?? [:]
                        next[key] = .object([
                            "connection_id": .string(cid),
                            "model": .string(cmodel),
                            "thinking_level": .null,
                        ])
                        data = try await store.request(path: "/api/model-settings/routing", method: "POST", body: .object(["roleRouting": .object(next), "merge": .bool(true)]))
                    }
                }
            }
        } label: {
            let resolvedLevel = data["resolvedRoleThinking"][key].string ?? ""
            let isManaged = key == "fast_read" || key == "task_observer"
            let baseText = currentConnID.isEmpty && optionalFollowFast ? "跟随快读（默认）" : (currentModel.isEmpty ? connName : "\(connName) · \(currentModel)")
            let thinkingTag = resolvedLevel.isEmpty ? "" : (isManaged ? " · 系统托管(\(resolvedLevel))" : " · \(resolvedLevel)")
            HStack {
                Text(title).foregroundStyle(.primary)
                Spacer()
                Text(baseText + thinkingTag)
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
                noticeIsWarning = false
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
                            if isVisionUnsupported(item) { Text("纯文本").summonFont(.caption).foregroundStyle(SummonTheme.warn) }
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
            if isVisionUnsupported(activeConn) {
                Text("纯文本 · 不支持看图（仅可用于快读与任务监督）")
                    .summonFont(.caption)
                    .foregroundStyle(SummonTheme.warn)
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
                        let result = formatModelTestNotice(res)
                        notice = result.text
                        noticeIsWarning = result.isWarning
                        if let refreshed = try? await store.request(path: "/api/model-settings") {
                            data = refreshed
                            if let updated = entries.first(where: { $0["id"] == activeConn["id"] }) { draft = updated }
                        }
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
                        if isVisionUnsupported(item) { Text("纯文本").summonFont(.caption).foregroundStyle(SummonTheme.warn) }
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
        if isVisionUnsupported(apiSelected) {
            Text("纯文本 · 不支持看图（仅可用于快读与任务监督）")
                .summonFont(.caption)
                .foregroundStyle(SummonTheme.warn)
        }
        ModelApiCompactForm(entry: apiDraft, selected: apiSelected, presets: data["presets"].array ?? [], busy: busy,
            save: { payload in run { try await save(payload) } },
            test: {
                run {
                    let res = try await store.request(path: "/api/model-settings/connections/\(component(apiSelected["id"]))/test", method: "POST", body: .object([:]))
                    let result = formatModelTestNotice(res)
                    notice = result.text
                    noticeIsWarning = result.isWarning
                    if let refreshed = try? await store.request(path: "/api/model-settings") {
                        data = refreshed
                        if let updated = entries.first(where: { $0["id"] == apiSelected["id"] }) { draft = updated }
                    }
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
            Text("所有已启用的本机工具平等协作（不设固定主引擎），Summon 根据实时余量、能力与下方全局经验自然选工具与续接会话。")
        }
    }

    private var hostExperienceSection: some View {
        Section {
            TextEditor(text: $hostExperienceText)
                .frame(minHeight: 110)
                .summonFont(.footnote)
                .disabled(busy || !hostExperienceLoaded)
            HStack {
                Text("\(hostExperienceText.count) / 6000 字")
                    .summonFont(.caption2)
                    .foregroundStyle(hostExperienceText.count > 6000 ? SummonTheme.warn : .secondary)
                Spacer()
                Button("保存全局经验") {
                    run {
                        var body: [String: SummonJSONValue] = ["content": .string(hostExperienceText)]
                        if let mtime = hostExperienceMtimeMs { body["expected_mtime_ms"] = .number(mtime) }
                        let saved = try await store.request(path: "/api/host-experience", method: "PUT", body: .object(body))
                        let content = saved["content"].stringValue
                        hostExperienceText = content
                        hostExperienceSavedText = content
                        hostExperienceMtimeMs = saved["mtime_ms"].double ?? 0
                        hostExperienceLoaded = true
                        notice = content.isEmpty ? "全局活经验已清空" : "全局活经验已保存（Bot 与工作工具同步生效）"
                    }
                }
                .disabled(busy || !hostExperienceLoaded)
            }
        } header: {
            Text("全局活经验（host-experience.md）")
        } footer: {
            Text("跨项目生效的全局规则（工具取向、套餐原则、本机环境避坑）；单个项目的细节请记在对应群聊详情的「项目活规矩」里。")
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
            busy = true; error = nil; noticeIsWarning = false
            defer { busy = false }
            do { try await action() } catch {
                if !Task.isCancelled {
                    self.error = error.localizedDescription
                    if case SummonAPIError.http(422, _, let code) = error,
                       code == "vision_unsupported_for_chat" || code == "vision_probe_inconclusive" {
                        if let refreshed = try? await store.request(path: "/api/model-settings") {
                            self.data = refreshed
                            if let currentID = self.draft["id"].string,
                               let updated = self.entries.first(where: { $0["id"].string == currentID }) {
                                self.draft = updated
                            }
                        }
                    } else if case SummonAPIError.http(409, _, _) = error {
                        await reloadHostExperience(preserveDirty: false)
                    }
                }
            }
        }
    }

    private func reloadHostExperience(preserveDirty: Bool) async {
        guard let exp = try? await store.request(path: "/api/host-experience") else { return }
        let content = exp["content"].stringValue
        let dirty = hostExperienceLoaded && hostExperienceText != hostExperienceSavedText
        if preserveDirty && dirty {
            return
        }
        hostExperienceMtimeMs = exp["mtime_ms"].double ?? 0
        hostExperienceSavedText = content
        hostExperienceText = content
        hostExperienceLoaded = true
    }

    private func reloadEnginesOnly() async throws {
        if let res = try? await store.request(path: "/api/engines") {
            if let items = res["items"].array { engines = items }
            if let discovered = res["discovered"].array { discoveredTools = discovered }
        }
        await reloadHostExperience(preserveDirty: false)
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
                for key in ["usage", "identity", "configured", "active", "effectiveBudget", "thinkingLevels", "effectivePurposes", "availableModels", "vision"] { payload.removeValue(forKey: key) }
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
                for key in ["usage", "identity", "configured", "active", "effectiveBudget", "thinkingLevels", "effectivePurposes", "availableModels", "vision"] { payload.removeValue(forKey: key) }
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
