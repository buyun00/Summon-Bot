import SwiftUI
import Foundation

@MainActor func executionTitle(_ value: SummonJSONValue, store: SummonStore) -> String {
    let role = value["bot_id"].string.map { store.name(for: $0) }
    let title = value["kind"].string == "conversation" ? "内部对话" : value["engine"].string ?? "执行会话"
    return role.map { title + " · " + $0 } ?? title
}

struct SummonExecutionView: View {
    @Environment(SummonStore.self) private var store
    let ref: SummonReference
    @State private var detail = SummonJSONValue.null
    @State private var logPages: [SummonJSONValue] = []
    @State private var pendingCommand: SummonExecutionRequest?
    @State private var stopResults: [SummonJSONValue] = []
    @State private var showStop = false
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        List {
            if let error { InlineError(message: error) }
            if detail == .null && busy { ProgressView() }
            if let status = detail["status"].string {
                let summaryText = executionReadableSummary(detail)
                if !summaryText.isEmpty {
                    Section("任务摘要") {
                        Text(summaryText).summonFont(.body).textSelection(.enabled)
                    }
                }
                Section("执行状态") {
                    LabeledContent("状态", value: SummonFormat.status(status))
                    let lastError = detail["last_error"]
                    let errorText = [lastError["code"].string, lastError["message"].string]
                        .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                    if !errorText.isEmpty { InlineError(message: "最近错误 · " + errorText) }
                    LabeledContent("控制", value: SummonFormat.status(detail["control"]["state"].stringValue))
                    if let stop = detail["control"]["stop_status"].string { LabeledContent("停止结果", value: SummonFormat.status(stop)) }
                    if let actor = detail["execution_actor"]["id"].string ?? detail["bot_id"].string {
                        LabeledContent("执行身份", value: store.name(for: actor))
                    }
                    if let submitter = detail["submitted_by"]["id"].string { LabeledContent("提交者", value: store.name(for: submitter)) }
                    if let call = detail["latest_call_id"].string {
                        NavigationLink("调用 \(call)") { SummonReferenceView(ref: SummonReference(kind: "call", id: call)) }
                    }
                    if detail["native"].object != nil {
                        DisclosureGroup("原生标识") { Text(detail["native"].prettyPrinted).textSelection(.enabled) }
                    }
                }
                Section("控制") {
                    if detail["can_stop"].bool == true && detail["control"]["state"].string != "paused" {
                        Button("暂停并请求停止", role: .destructive) { showStop = true }.disabled(busy || !store.protocolReady)
                    }
                    ForEach(stopResults, id: \.prettyPrinted) { result in
                        if let target = SummonReference(result["target"]) {
                            Text(store.label(target) + " · " + SummonFormat.status(result["control"]["stop_status"].stringValue))
                        }
                    }
                }
                ForEach(SummonInputOption.options(detail)) { option in
                    SummonNativeInput(option: option, disabled: busy || !store.protocolReady) { input in
                        await command(kind: option.kind, input: input, requestId: option.requestId)
                    }
                    .id(detail["control_version"].stringValue + option.id)
                }
                Section {
                    DisclosureGroup("查看原始执行日志（排障）") {
                        ForEach(Array(logPages.enumerated()), id: \.offset) { _, page in logRows(page) }
                        if logPages.last?["next_cursor"].string != nil {
                            Button("读取后续日志") { Task { await load(append: true) } }.disabled(busy || !store.protocolReady)
                        }
                    }
                }
            }
        }
        .navigationTitle(detail == .null ? store.label(ref) : executionTitle(detail, store: store))
        .refreshable { await load() }
        .task(id: store.protocolReady) { if store.protocolReady { await load() } }
        .toolbar { ToolbarItem(placement: .primaryAction) {
            Button("刷新", systemImage: "arrow.clockwise") { Task { await load() } }.disabled(busy || !store.protocolReady)
        } }
        .confirmationDialog("选择停止范围", isPresented: $showStop) {
            Button("当前目标", role: .destructive) { Task { await command(kind: "stop", scope: "target") } }
            Button("当前目标及其独占调用", role: .destructive) { Task { await command(kind: "stop", scope: "target_and_owned_calls") } }
        }
    }

    private func logRows(_ page: SummonJSONValue) -> some View {
        let outputs = page["output_pages"].array ?? (page["output_page"] == .null ? [] : [page["output_page"]])
        return Group {
            if outputs.isEmpty && page["output"] != .null {
                Text(page["output"].string ?? page["output"].prettyPrinted).textSelection(.enabled)
            }
            ForEach(Array(outputs.enumerated()), id: \.offset) { _, output in Text(output["text"].stringValue).textSelection(.enabled) }
            ForEach(Array(((page["messages"].array ?? []) + (page["output_events"].array ?? [])).enumerated()), id: \.offset) { _, entry in
                let message = entry["message"] == .null ? entry : entry["message"]
                VStack(alignment: .leading, spacing: 5) {
                    Text(message["role"].string ?? entry["type"].string ?? "输出").summonFont(.caption).foregroundStyle(.secondary)
                    Text(message["content"].array?.map { $0["text"].string ?? $0.prettyPrinted }.joined(separator: "\n")
                         ?? message["content"].string ?? message["text"].string ?? message.prettyPrinted).textSelection(.enabled)
                }
            }
        }.font(.system(.footnote, design: .monospaced))
    }

    private func load(append: Bool = false) async {
        guard !busy else { return }
        busy = true; error = nil
        defer { busy = false }
        do {
            let page = try await store.read(ref, cursor: append ? logPages.last?["next_cursor"].string : nil)
            detail = page
            if !append { logPages = [page] }
            else if page["next_cursor"] != logPages.last?["next_cursor"] || !page["output_page"]["text"].stringValue.isEmpty ||
                page["messages"].array?.isEmpty == false || page["output_events"].array?.isEmpty == false { logPages.append(page) }
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }

    private func command(kind: String, input: SummonJSONValue? = nil, requestId: String? = nil, scope: String? = nil) async {
        guard !busy, let execution = SummonReference(detail["execution_ref"]), execution == ref,
              let version = detail["control_version"].int else { return }
        busy = true; error = nil
        var body: [String: SummonJSONValue] = ["target": execution.json, "control_version": .number(Double(version))]
        if kind == "stop", let scope { body["scope"] = .string(scope) }
        else {
            body["kind"] = .string(kind)
            body["input"] = input
            if let requestId, !requestId.isEmpty { body["request_id"] = .string(requestId) }
        }
        let payload = SummonJSONValue.object(body)
        let request = pendingCommand.flatMap { $0.kind == kind && $0.body == payload ? $0 : nil }
            ?? SummonExecutionRequest(kind: kind, body: payload, id: SummonStore.newID())
        pendingCommand = request
        do {
            let result = try await store.request(path: "/api/executions/" + (kind == "stop" ? "stop" : "input"),
                                                 method: "POST", body: request.body, clientID: request.id)
            if let status = result["status"].string, ["unknown", "prepared", "not_submitted", "failed", "unsupported"].contains(status) {
                error = SummonFormat.status(status) + (result["call_id"].string.map { " · " + $0 } ?? "")
            } else { pendingCommand = nil }
            if kind == "stop" { stopResults = result["targets"].array ?? result["results"].array ?? [] }
            let next = try await store.read(ref)
            detail = next; logPages = [next]
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        busy = false
    }
}

private struct SummonExecutionRequest {
    let kind: String
    let body: SummonJSONValue
    let id: String
}

private struct SummonNativeInput: View {
    let option: SummonInputOption
    let disabled: Bool
    let submit: (SummonJSONValue) async -> Void
    @State private var text = ""
    @State private var error: String?

    var body: some View {
        Section(option.label) {
            if let rid = option.requestId, !rid.isEmpty { LabeledContent("请求标识", value: rid) }
            if let question = option.question { Text(question) }
            if option.choices.isEmpty {
                TextField("输入", text: $text, axis: .vertical).lineLimit(2...8)
            } else {
                Picker("回答", selection: $text) {
                    Text("选择回答").tag("")
                    ForEach(option.choices, id: \.prettyPrinted) { choice in
                        if let id = choice["id"].string { Text(choice["label"].string ?? id).tag(id) }
                    }
                }
            }
            Button(option.label) {
                Task {
                    error = nil
                    await submit(.string(text))
                }
            }.disabled(disabled || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            if let error { InlineError(message: error) }
        }
    }
}
