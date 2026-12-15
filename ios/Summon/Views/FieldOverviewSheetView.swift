import SwiftUI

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
            proactiveControls
            tensionsSection
            mandatesSection
            ideasSection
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

    @ViewBuilder
    private var proactiveControls: some View {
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
    }

    @ViewBuilder
    private var tensionsSection: some View {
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
    }

    @ViewBuilder
    private var mandatesSection: some View {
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
                        mandateActions(id: id, status: status, version: version)
                    }
                    .padding(.vertical, 4)
                }
            }
        }
    }

    @ViewBuilder
    private func mandateActions(id: String, status: String, version: Int?) -> some View {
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

    @ViewBuilder
    private var ideasSection: some View {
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
