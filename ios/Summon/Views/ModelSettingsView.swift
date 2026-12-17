import SwiftUI
import Foundation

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
    ModelChatRoleDef(id: "room_dream", title: "后台记忆整理", optionalFollowFast: true),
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

                    deepDiscussRow(configured: configured)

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
    private func deepDiscussRow(configured: [SummonJSONValue]) -> some View {
        let deepLabel = data["effectiveDeepTrack"]["label"].stringValue
        let displayLabel = deepLabel.isEmpty ? "自动托管（推荐）" : deepLabel
        Menu {
            Button("自动托管（推荐 · 按家底与油箱择优）") {
                run {
                    data = try await store.request(
                        path: "/api/model-settings/routing",
                        method: "POST",
                        body: .object(["deepDiscuss": .object(["mode": .string("auto")]), "merge": .bool(true)])
                    )
                }
            }
            Button("关闭（始终仅用常规主脑）") {
                run {
                    data = try await store.request(
                        path: "/api/model-settings/routing",
                        method: "POST",
                        body: .object(["deepDiscuss": .object(["mode": .string("off")]), "merge": .bool(true)])
                    )
                }
            }
            ForEach(Array(configured.enumerated()), id: \.offset) { _, conn in
                let cid = conn["id"].stringValue
                let cname = conn["name"].stringValue
                let cmodel = conn["model"].stringValue
                if !isVisionUnsupported(conn) {
                    Button("聊天 · \(cname) · \(cmodel)") {
                        run {
                            data = try await store.request(
                                path: "/api/model-settings/routing",
                                method: "POST",
                                body: .object([
                                    "deepDiscuss": .object([
                                        "mode": .string("chat"),
                                        "connection_id": .string(cid),
                                        "model": .string(cmodel),
                                        "thinking_level": .null,
                                    ]),
                                    "merge": .bool(true),
                                ])
                            )
                        }
                    }
                }
            }
            ForEach(Array(enabledEngines.enumerated()), id: \.offset) { _, eng in
                let eid = eng["id"].stringValue
                let ename = eng["name"].stringValue
                Button("工作引擎只读热会话 · \(ename)") {
                    run {
                        data = try await store.request(
                            path: "/api/model-settings/routing",
                            method: "POST",
                            body: .object([
                                "deepDiscuss": .object([
                                    "mode": .string("engine"),
                                    "engine_id": .string(eid),
                                ]),
                                "merge": .bool(true),
                            ])
                        )
                    }
                }
            }
        } label: {
            HStack {
                Text("方案深思").foregroundStyle(.primary)
                Spacer()
                Text(displayLabel)
                    .summonFont(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .disabled(busy)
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
            let isManaged = key == "task_observer"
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
            subscriptionSetup(kind: kind, label: label, localAvailable: localAvailable)
        } else {
            let activeConn = list.first { $0["id"] == draft["id"] } ?? list[0]
            let isLocal = activeConn["authMode"].stringValue == "\(kind)-local"
            subscriptionIdentity(activeConn, choices: list, isLocal: isLocal)
            subscriptionAuthorization(activeConn, kind: kind, label: label, isLocal: isLocal)
            subscriptionManagement(activeConn, kind: kind, label: label, canImport: localAvailable && !hasLocalConn)
            ModelConnectionAdvancedFields(entry: activeConn, selected: activeConn, presets: data["presets"].array ?? [], busy: busy,
                save: { payload in run { try await save(payload) } },
                discover: { try await store.request(path: "/api/model-settings/connections/\(component(activeConn["id"]))/models?discover=1")["models"].array ?? [] })
                .id("sub-\(activeConn["id"].stringValue)-\(activeConn["model"].stringValue)")
        }
    }

    @ViewBuilder
    private func subscriptionSetup(kind: String, label: String, localAvailable: Bool) -> some View {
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
    }

    @ViewBuilder
    private func subscriptionIdentity(_ activeConn: SummonJSONValue, choices list: [SummonJSONValue], isLocal: Bool) -> some View {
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
    }

    @ViewBuilder
    private func subscriptionAuthorization(_ activeConn: SummonJSONValue, kind: String, label: String, isLocal: Bool) -> some View {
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
                    if let refreshed = (try? await store.request(path: "/api/model-settings")) {
                        data = refreshed
                        if let updated = entries.first(where: { $0["id"] == activeConn["id"] }) { draft = updated }
                    }
                }
            }
            .disabled(busy)
        }
    }

    @ViewBuilder
    private func subscriptionManagement(_ activeConn: SummonJSONValue, kind: String, label: String, canImport: Bool) -> some View {
        let isDefault = activeConn["active"].bool == true
        Button(isDefault ? "取消默认" : "设为默认") {
            run {
                data = try await store.request(path: "/api/model-settings/active", method: "POST", body: .object(["id": isDefault ? .null : activeConn["id"]]))
                try await store.refreshModelUsage(force: true)
            }
        }
        .disabled(busy)
        if canImport {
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
                    if let refreshed = (try? await store.request(path: "/api/model-settings")) {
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
                let statusText: String = {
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
                            Text(statusText).summonFont(.caption).foregroundStyle(isAvailable ? modelTint : .secondary)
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
                        if let refreshed = (try? await store.request(path: "/api/model-settings")) {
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
        if let res = (try? await store.request(path: "/api/engines")) {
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
