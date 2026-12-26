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
    private var followUpActions: [SummonJSONValue] { overview["follow_up_actions"].array ?? [] }
    private var activeExperiments: [SummonJSONValue] { overview["active_experiments"].array ?? [] }
    private var subscriptions: [SummonJSONValue] { overview["subscriptions"].array ?? [] }
    private var recentDecisions: [SummonJSONValue] { overview["recent_decisions"].array ?? [] }
    private var cognitionSummary: SummonJSONValue { overview["cognition_summary"] }
    private var budgetLedger: SummonJSONValue { overview["budget_ledger"] }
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
        case "superseded": return "已替代"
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
            experimentsSection
            followUpActionsSection
            mandatesSection
            tensionsSection
            ideasSection
            subscriptionsSection
            decisionsSection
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
            HStack {
                Text("分类统计")
                Spacer()
                Text("外部事件 \(cognitionSummary["external_event_tensions"].int ?? 0) · 跟进 \(cognitionSummary["followup_tensions"].int ?? 0) · 发现 \(cognitionSummary["autonomous_discoveries"].int ?? 0) · 影子 \(cognitionSummary["shadow_decisions"].int ?? 0)")
                    .summonFont(.caption)
                    .foregroundStyle(.secondary)
            }
            let todayCalls = budgetLedger["today"]["calls"].int ?? 0
            let todayTokens = (budgetLedger["today"]["measured_tokens"].int ?? 0) + (budgetLedger["today"]["estimated_tokens"].int ?? 0)
            let activeRes = budgetLedger["active_autonomous_reservations"].int ?? 0
            HStack {
                Text("今日自主消耗")
                Spacer()
                Text("\(todayCalls) 次 · \(todayTokens) tok · 预留 \(activeRes)")
                    .summonFont(.caption)
                    .foregroundStyle(.secondary)
            }
            Toggle("允许后台隐式发现与主动提醒", isOn: Binding(
                get: { implicitEnabled },
                set: { value in
                    Task {
                        do { try await store.updateProactiveSettings(["implicit_proactive_enabled": .bool(value)]) }
                        catch { self.error = error.localizedDescription }
                    }
                }
            ))
            Toggle("L4 影子评估（严格只读，仅记录不执行不发言）", isOn: Binding(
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
                        if let waitReason = item["wait_reason"].string, !waitReason.isEmpty {
                            Text("等待条件：\(waitReason)")
                                .summonFont(.caption)
                                .foregroundStyle(.secondary)
                        }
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
                    let summary = item["summary"].string ?? item["goal_summary"].string ?? item["scope_summary"].string ?? ""
                    let runs = item["usage_ledger"]["total_runs"].int ?? 0
                    let minutes = Int(item["usage_ledger"]["total_minutes"].double ?? 0)
                    let maxCost = item["resources"]["max_cost_usd"].double ?? 0
                    let freqMax = item["frequency_limit"]["max_per_period"].int
                    let freqHrs = item["frequency_limit"]["period_hours"].int
                    let freqLabel = (freqMax != nil && freqHrs != nil) ? "每 \(freqHrs!)h 最多 \(freqMax!) 次" : "不限频"
                    let durLimit = item["duration_limit_minutes"].int
                    let durLabel = durLimit.map { "单次≤\($0)m" } ?? "不限时"
                    let validUntil = item["valid_until"].string ?? item["expires_at"].string ?? ""
                    let expiryLabel = validUntil.isEmpty ? "长期有效" : "到期 \(String(validUntil.prefix(10)))"
                    let allowedList = (item["allowed_actions"].array ?? []).compactMap { $0.string }
                    let forbiddenList = (item["forbidden_actions"].array ?? []).compactMap { $0.string }
                    let deliveryTarget = item["delivery_target"].string ?? ""
                    let termsSummary = [
                        allowedList.isEmpty ? "" : "允许：\(allowedList.joined(separator: "、"))",
                        forbiddenList.isEmpty ? "" : "禁止：\(forbiddenList.joined(separator: "、"))",
                        deliveryTarget.isEmpty ? "" : "交付至：\(deliveryTarget)",
                    ].filter { !$0.isEmpty }.joined(separator: " · ")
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
                        if !termsSummary.isEmpty {
                            Text(termsSummary).summonFont(.caption2).foregroundStyle(.secondary)
                        }
                        Text("已执行 \(runs) 次 · \(minutes) 分钟 · \(freqLabel) · \(durLabel) · \(expiryLabel) · \(maxCost > 0 ? String(format: "预算上限 $%.2f", maxCost) : "禁止额外付费")")
                            .summonFont(.caption2)
                            .foregroundStyle(.secondary)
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

    @ViewBuilder
    private var experimentsSection: some View {
        if !activeExperiments.isEmpty {
            Section("L5 受托实验 · Experiments（\(activeExperiments.count)）") {
                ForEach(Array(activeExperiments.enumerated()), id: \.offset) { _, item in
                    let title = item["title"].string ?? item["experiment_id"].string ?? "实验"
                    let status = item["status"].string ?? ""
                    let verdict = item["evaluation_verdict"].string ?? ""
                    let objective = item["objective"].string ?? ""
                    let observed = item["observed_result"].string ?? ""
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(title).summonFont(.subheadline, weight: .semibold)
                            Spacer()
                            Text(verdict.isEmpty ? status : "\(status) · \(verdict)")
                                .summonFont(.caption2)
                                .foregroundStyle(.secondary)
                        }
                        if !objective.isEmpty { Text(objective).summonFont(.footnote).foregroundStyle(.secondary) }
                        if !observed.isEmpty { Text("实测：\(observed)").summonFont(.caption).foregroundStyle(.secondary) }
                    }
                    .padding(.vertical, 2)
                }
            }
        }
    }

    @ViewBuilder
    private var followUpActionsSection: some View {
        if !followUpActions.isEmpty {
            Section("可恢复后续动作（\(followUpActions.count)）") {
                ForEach(Array(followUpActions.enumerated()), id: \.offset) { _, item in
                    let id = item["id"].string ?? ""
                    let kind = item["action_kind"].string ?? "action"
                    let status = item["status"].string ?? ""
                    let summary = item["summary"].string ?? item["target_id"].string ?? ""
                    let retryReason = item["retry_reason"].string ?? ""
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(kind).summonFont(.caption, weight: .semibold)
                            Text(status).summonFont(.caption2).foregroundStyle(.secondary)
                            Spacer()
                            if !id.isEmpty {
                                Button("取消") {
                                    busyID = id
                                    Task {
                                        defer { busyID = nil }
                                        do { try await store.cancelFieldAction(id: id) }
                                        catch { self.error = error.localizedDescription }
                                    }
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.mini)
                                .disabled(busyID == id)
                            }
                        }
                        if !summary.isEmpty { Text(summary).summonFont(.footnote).foregroundStyle(.secondary) }
                        if !retryReason.isEmpty { Text("说明：\(retryReason)").summonFont(.caption2).foregroundStyle(.secondary) }
                    }
                    .padding(.vertical, 2)
                }
            }
        }
    }

    @ViewBuilder
    private var subscriptionsSection: some View {
        if !subscriptions.isEmpty {
            Section("外部来源订阅（\(subscriptions.count)）") {
                ForEach(Array(subscriptions.enumerated()), id: \.offset) { _, item in
                    let sourceId = item["source_id"].string ?? ""
                    let sourceType = item["source_type"].string ?? ""
                    let desc = item["description"].string ?? ""
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(sourceId).summonFont(.subheadline, weight: .medium)
                            Spacer()
                            Text(item["enabled"].bool == false ? "已停用" : sourceType)
                                .summonFont(.caption2)
                                .foregroundStyle(.secondary)
                        }
                        if !desc.isEmpty { Text(desc).summonFont(.caption).foregroundStyle(.secondary) }
                    }
                    .padding(.vertical, 2)
                }
            }
        }
    }

    @ViewBuilder
    private var decisionsSection: some View {
        if !recentDecisions.isEmpty {
            Section("近期认知决策与校正（\(min(recentDecisions.count, 10))）") {
                ForEach(Array(recentDecisions.prefix(10).enumerated()), id: \.offset) { _, item in
                    let isShadow = item["shadow"].bool == true
                    let dType = item["decision_type"].string ?? "reflection"
                    let rationale = item["rationale"].string ?? item["abandon_reason"].string ?? item["ai_introduced_choice"].string ?? ""
                    let outcomes = item["outcomes"].array?.count ?? 0
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text("\(isShadow ? "影子" : "正式") · \(dType)").summonFont(.caption, weight: .semibold)
                            Spacer()
                            if outcomes > 0 {
                                Text("已校正 \(outcomes)").summonFont(.caption2).foregroundStyle(.secondary)
                            }
                        }
                        if !rationale.isEmpty {
                            Text(rationale).summonFont(.footnote).foregroundStyle(.secondary).lineLimit(3)
                        }
                    }
                    .padding(.vertical, 2)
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
