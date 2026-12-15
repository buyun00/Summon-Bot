import SwiftUI

extension ChatView {
    private var pendingInputExecutions: [SummonJSONValue] {
        roomExecutions.filter { ["needs_input", "awaiting_input"].contains($0["status"].stringValue) }
    }

    private var answeredPromptIDs: Set<String> {
        var ids = Set<String>()
        for msg in store.messagesForRoom(roomID, includePending: false) {
            if msg.promptAnswer != nil { ids.insert(msg.id) }
            if let pid = msg.promptResponse?["prompt_message_id"].string, !pid.isEmpty { ids.insert(pid) }
        }
        return ids
    }
    private var unansweredStructuredPrompts: [SummonMessage] {
        guard room?.isArchived != true else { return [] }
        let answered = answeredPromptIDs
        let list = visibleMessages.reversed().filter { msg in
            guard !msg.isOwn && msg.senderId != "system" else { return false }
            guard let questions = msg.prompt?["questions"].array, !questions.isEmpty else { return false }
            return !answered.contains(msg.id)
        }
        return list.sorted { lhs, rhs in
            let lStrong = ["confirm", "permission", "secret"].contains(lhs.prompt?["kind"].string ?? "")
            let rStrong = ["confirm", "permission", "secret"].contains(rhs.prompt?["kind"].string ?? "")
            return lStrong && !rStrong
        }
    }
    var unansweredOpenReply: SummonPendingPrompt? {
        guard room?.isArchived != true, let pending = room?.pending_prompt, pending.kind == "reply" else { return nil }
        return pending
    }
    var waitingUserTask: SummonRoomTask? {
        guard room?.isArchived != true else { return nil }
        return roomTasks.first { task in
            guard task.isWaiting, !task.isGateLocked, task.effectiveRuntimeStatus == nil else { return false }
            let reason = task.waiting_reason ?? ""
            for keyword in ["用户", "拍板", "确认", "回复", "回答", "选择", "授权", "审批", "点头", "等你", "待你", "决定", "意见"] {
                if reason.contains(keyword) { return true }
            }
            return false
        }
    }
    var isAwaitingReply: Bool {
        unansweredStructuredPrompts.isEmpty && pendingInputExecutions.isEmpty && (unansweredOpenReply != nil || waitingUserTask != nil)
    }

    @ViewBuilder
    var pendingPromptDock: some View {
        if let msg = unansweredStructuredPrompts.first, let prompt = msg.prompt {
            let kind = prompt["kind"].string ?? "question"
            let dockKey = msg.id
            let collapsed = collapsedPromptDockKeys.contains(dockKey)
            let badgeText = kind == "secret" ? "隐私输入" : kind == "permission" ? "权限确认" : kind == "confirm" ? "待你确认" : "待你选择"
            let firstQuestionLabel: String? = prompt["questions"].array?.first.flatMap { $0["label"].string }
            let titleText = prompt["title"].string ?? firstQuestionLabel ?? badgeText
            let extra = unansweredStructuredPrompts.count + (unansweredOpenReply != nil ? 1 : 0) - 1
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Circle().fill(Color.orange).frame(width: 8, height: 8)
                    Text(badgeText)
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Color.orange, in: Capsule())
                    Text(titleText)
                        .summonFont(.footnote, weight: .semibold)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if extra > 0 {
                        Text("+\(extra)")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(.orange)
                    }
                    Spacer(minLength: 4)
                    Button(collapsed ? "展开" : "收起") {
                        if collapsed { collapsedPromptDockKeys.remove(dockKey) }
                        else { collapsedPromptDockKeys.insert(dockKey) }
                    }
                    .summonFont(.caption, weight: .semibold)
                    .foregroundStyle(Color.orange)
                    .buttonStyle(.plain)
                }
                if !collapsed {
                    ScrollView {
                        MessagePromptCardView(message: msg, roomID: roomID, prompt: prompt).id(msg.id)
                    }
                    .frame(maxHeight: 240)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 15))
            .overlay { RoundedRectangle(cornerRadius: 15).stroke(Color.orange.opacity(0.45), lineWidth: 1.2) }
            .padding(.horizontal, 14)
        }
    }

    @ViewBuilder
    var suspendedRunNotices: some View {
        let roomSuspended = store.suspendedRunsForRoom(roomID)
        if !roomSuspended.isEmpty {
            let latestByBot: [SummonJSONValue] = {
                var seen: [String: SummonJSONValue] = [:]
                var order: [String] = []
                for run in roomSuspended {
                    let key = run["bot_id"].stringValue
                    if seen[key] == nil { order.append(key) }
                    seen[key] = run
                }
                return order.compactMap { seen[$0] }
            }()
            VStack(alignment: .leading, spacing: 6) {
                ForEach(latestByBot.indices, id: \.self) { index in
                    let run = latestByBot[index]
                    let botName = store.name(for: run["bot_id"].stringValue)
                    let errCode = run["error"]["code"].stringValue
                    let isAuth = errCode == "auth_expired"
                    let isQuota = errCode == "quota_exhausted"
                    let isModelConfig = errCode == "connection_unconfigured" || errCode == "connection_forbidden" || errCode == "model_binding_changed"
                    let summary: String = switch errCode {
                    case "auth_expired": "模型登录已失效"
                    case "quota_exhausted": "模型额度已用尽"
                    case "connection_unconfigured", "connection_forbidden", "model_binding_changed": "模型配置不可用"
                    case "context_limit": "上下文超出上限"
                    case "room_summary_incomplete", "session_summary_incomplete": "历史记忆整理失败"
                    case "model_transport_interrupted": "模型连接中断"
                    case "model_response_incomplete": "模型响应未完成"
                    default: "暂时无法回复"
                    }
                    HStack(spacing: 8) {
                        Text("\(botName) · \(summary)").summonFont(.caption).foregroundStyle(SummonTheme.warn)
                        Spacer()
                        if isAuth {
                            Button("重新登录") { showModels = true }.summonFont(.caption, weight: .medium).foregroundStyle(SummonTheme.warn)
                        } else if isQuota || isModelConfig {
                            Button("更换模型") { showModels = true }.summonFont(.caption, weight: .medium).foregroundStyle(SummonTheme.warn)
                        } else if let convID = run["conversation_id"].string {
                            Button("重试") {
                                Task {
                                    do { try await store.retrySuspendedRun(conversationID: convID, runID: run["run_id"].string); localError = nil }
                                    catch { localError = error.localizedDescription }
                                }
                            }.summonFont(.caption, weight: .medium).foregroundStyle(SummonTheme.warn)
                        }
                        Button("忽略") {
                            Task {
                                do { try await store.dismissSuspendedRun(roomID: roomID, botID: run["bot_id"].string, runID: run["run_id"].string); localError = nil }
                                catch { localError = error.localizedDescription }
                            }
                        }.summonFont(.caption, weight: .medium).foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(SummonTheme.warn.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
                }
            }
            .padding(.horizontal, 14)
        }
    }

    @ViewBuilder
    var pendingExecutionInputs: some View {
        if !pendingInputExecutions.isEmpty {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(pendingInputExecutions, id: \.executionPromptIdentity) { pendingExec in
                        let pendingRequests = pendingExec["pending_requests"].array ?? []
                        if !pendingRequests.isEmpty {
                            ForEach(pendingRequests, id: \.pendingRequestID) { request in
                                ExecutionPendingPromptCard(exec: pendingExec, request: request) { localError = $0 }
                                    .padding(.horizontal, 14)
                                    .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 6)))
                            }
                        } else if let ref = SummonReference(pendingExec["execution_ref"]) {
                            Button { activeExecutionRef = ref } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: "questionmark.circle.fill")
                                        .foregroundStyle(SummonTheme.warn)
                                    Text("有待处理的确认或输入请求")
                                        .summonFont(.caption, weight: .medium)
                                        .foregroundStyle(.primary)
                                    Spacer()
                                    Text("去回复")
                                        .summonFont(.caption, weight: .semibold)
                                        .foregroundStyle(SummonTheme.warn)
                                }
                                .padding(.horizontal, 14)
                                .padding(.vertical, 9)
                                .glassEffect(.regular, in: .rect(cornerRadius: 16))
                            }
                            .buttonStyle(.plain)
                            .padding(.horizontal, 14)
                            .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 6)))
                        }
                    }
                }
            }
            .frame(maxHeight: 240)
            .scrollBounceBehavior(.basedOnSize)
        }
    }
}

private extension SummonJSONValue {
    var executionPromptIdentity: [String] {
        [self["execution_ref"]["kind"].stringValue, self["execution_ref"]["id"].stringValue, String(self["control_version"].int ?? 0)]
    }
    var pendingRequestID: String { self["request_id"].string ?? self["id"].stringValue }
}

private struct ExecutionPendingPromptCard: View {
    @Environment(SummonStore.self) private var store
    let exec: SummonJSONValue
    let request: SummonJSONValue
    let onError: (String) -> Void

    @State private var selectedChoice = ""
    @State private var freeText = ""
    @State private var busy = false

    private var isApproval: Bool { request["kind"].string == "approval" }
    private var choices: [SummonJSONValue] { request["choices"].array ?? [] }
    private var currentValue: String { choices.isEmpty ? freeText.trimmingCharacters(in: .whitespacesAndNewlines) : selectedChoice }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 8) {
                Text(isApproval ? "执行权限审批" : "执行会话提问")
                    .summonFont(.caption2, weight: .semibold)
                    .foregroundStyle(isApproval ? SummonTheme.warn : .secondary)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background((isApproval ? SummonTheme.warn : Color.secondary).opacity(0.14), in: Capsule())
                let actorID = exec["execution_actor"]["id"].string ?? exec["bot_id"].string ?? ""
                Text(store.name(for: actorID) + (exec["engine"].string.map { " · \($0)" } ?? ""))
                    .summonFont(.caption, weight: .semibold).lineLimit(1)
            }
            if let q = request["question"].string, !q.isEmpty {
                Text(q).summonFont(.footnote).fixedSize(horizontal: false, vertical: true)
            }
            if !choices.isEmpty {
                HStack(spacing: 8) {
                    ForEach(Array(choices.enumerated()), id: \.offset) { _, choice in
                        let cid = choice["id"].stringValue
                        let label = choice["label"].string ?? cid
                        let selected = selectedChoice == cid
                        let accent: Color = cid == "accept" ? SummonTheme.ok : ["deny", "decline", "cancel"].contains(cid) ? .red : .primary
                        Button {
                            selectedChoice = cid
                            Task { await submitValue(cid) }
                        } label: {
                            Text(busy && selected ? "\(label) · 提交中…" : label)
                                .summonFont(.footnote, weight: selected ? .semibold : .regular)
                                .padding(.horizontal, 12).padding(.vertical, 7)
                                .background(selected ? accent.opacity(0.14) : Color.clear, in: Capsule())
                                .overlay { Capsule().stroke(selected ? accent : SummonTheme.bubbleStroke, lineWidth: selected ? 1.2 : 0.7) }
                        }
                        .buttonStyle(.plain)
                        .disabled(busy || !store.protocolReady)
                    }
                }
            } else {
                TextField("输入回答…", text: $freeText)
                    .summonFont(.footnote)
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .background(SummonTheme.background, in: RoundedRectangle(cornerRadius: 10))
                    .overlay { RoundedRectangle(cornerRadius: 10).stroke(SummonTheme.bubbleStroke, lineWidth: 0.8) }
                    .submitLabel(.send)
                    .onSubmit { if !currentValue.isEmpty { Task { await submit() } } }
                    .disabled(busy)
            }
            let skipId = choices.first(where: { ["cancel", "decline", "deny"].contains($0["id"].stringValue) })?["id"].string
            if choices.isEmpty || skipId != nil {
                HStack(spacing: 8) {
                    Spacer()
                    if let skipId {
                        Button("跳过") {
                            Task { await submitValue(skipId) }
                        }
                        .summonFont(.footnote, weight: .medium)
                        .buttonStyle(.bordered)
                        .disabled(busy || !store.protocolReady)
                    }
                    if choices.isEmpty {
                        Button {
                            Task { await submit() }
                        } label: {
                            Text(busy ? "提交中…" : isApproval ? "确认审批" : "提交回答")
                                .summonFont(.footnote, weight: .semibold)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(busy || !store.protocolReady || currentValue.isEmpty)
                    }
                }
            }
        }
        .padding(12)
        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.warn.opacity(0.4), lineWidth: 0.9) }
    }

    private func submit() async {
        await submitValue(currentValue)
    }

    private func submitValue(_ value: String) async {
        guard !busy, !value.isEmpty else { return }
        busy = true
        defer { busy = false }
        do {
            try await store.submitPendingExecutionInput(
                target: exec["execution_ref"],
                controlVersion: exec["control_version"].int ?? 1,
                requestId: request["request_id"].string ?? request["id"].string,
                input: value
            )
            selectedChoice = ""
            freeText = ""
        } catch {
            onError(error.localizedDescription)
        }
    }
}
