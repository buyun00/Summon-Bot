import SwiftUI
import Foundation

let modelTint = SummonTheme.ok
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
struct ModelBrandImage: View {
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

private struct ModelCardMetrics {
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
                quotaTitle(title)
                quotaMetrics(m)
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

    @ViewBuilder
    private func quotaTitle(_ title: String) -> some View {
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
    }

    @ViewBuilder
    private func quotaMetrics(_ m: ModelCardMetrics) -> some View {
        if m.isLoading {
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
}

struct ModelUsageDetails: View {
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
            else if (usage["windows"].array ?? []).isEmpty && (usage["balances"].array ?? []).isEmpty && usage["balance"].object == nil { Text("供应商未返回额度数值").summonFont(.caption).foregroundStyle(.secondary) }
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
