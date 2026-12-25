import SwiftUI
import Foundation
import QuickLook

struct SummonReferencePicker: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let roomID: String
    let onSelect: (SummonReference) -> Void
    @State private var files: [SummonJSONValue] = []
    @State private var fileID = ""
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if let error { InlineError(message: error) }
                if files.isEmpty && error == nil { Text("暂无可引用的群资料").foregroundStyle(.secondary) }
                ForEach(files, id: \.prettyPrinted) { file in
                    if let ref = SummonReference(file["ref"]) {
                        Button(file["path"].string ?? store.label(ref)) { onSelect(ref); dismiss() }
                    }
                }
                Section("按文件 ID 引用") {
                    TextField("文件 ID", text: $fileID).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("加入消息") {
                        onSelect(SummonReference(kind: "file", id: fileID.trimmingCharacters(in: .whitespacesAndNewlines)))
                        dismiss()
                    }.disabled(fileID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .navigationTitle("引用资料")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
            .task {
                do { files = try await store.list("/api/files?room=" + SummonAPIClient.component(roomID)) }
                catch { if !Task.isCancelled { self.error = error.localizedDescription } }
            }
        }
    }
}

struct SummonReferenceView: View {
    @Environment(SummonStore.self) private var store
    let ref: SummonReference
    @State private var value = SummonJSONValue.null
    @State private var preview: URL?
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        switch ref.kind {
        case "file": SummonFileView(ref: ref)
        case "bot": BotDetailsView(botID: ref.id)
        case "room": RoomDetailsView(roomID: ref.id)
        case "workspace_file":
            List {
                if let error { InlineError(message: error) }
                if let fp = ref.filePath { LabeledContent("工作区路径", value: fp) }
                if let ws = ref.workspaceId, let fp = ref.filePath {
                    Button("下载 / 预览最新内容", systemImage: "arrow.down.circle") {
                        Task {
                            busy = true; defer { busy = false }
                            do { preview = try await store.downloadWorkspaceFile(workspaceID: ws, path: fp); error = nil }
                            catch { self.error = error.localizedDescription }
                        }
                    }.disabled(busy || !store.protocolReady)
                }
            }
            .navigationTitle(store.label(ref))
            .quickLookPreview($preview)
        default:
            List {
                if let error { InlineError(message: error) }
                else if value == .null { ProgressView() }
                else if ref.kind == "session" || ref.kind == "conversation" {
                    let summary = executionReadableSummary(value)
                    LabeledContent("执行", value: executionTitle(value, store: store))
                    if let status = value["status"].string {
                        LabeledContent("状态", value: SummonFormat.status(status))
                    }
                    if !summary.isEmpty {
                        Section("摘要") {
                            Text(summary).summonFont(.body).textSelection(.enabled)
                        }
                    }
                } else if ref.kind == "event" {
                    Text(store.name(for: value["senderId"].string ?? "platform"))
                    Text(value["content"].stringValue).textSelection(.enabled)
                    ForEach(value["mentions"].array ?? [], id: \.prettyPrinted) { id in
                        Text("@" + store.name(for: id.stringValue)).summonFont(.caption)
                    }
                } else if ref.kind == "call" {
                    let execStatus = value["result"]["status"].string ?? value["status"].string ?? "unknown"
                    let httpStatus = value["result"]["status"].int
                    let exitCode = value["result"]["exit_code"].int ?? value["result"]["native"]["exit_code"].int ?? value["result"]["output"]["exit_code"].int
                    let errCode = value["result"]["code"].string ?? value["result"]["output"]["code"].string
                    let errText = value["result"]["error"].string ?? value["result"]["output"]["error"].string
                    let outText = value["result"]["output"].string ?? value["result"]["output"]["text"].string ?? value["result"]["output"]["message"].string
                    LabeledContent("工具", value: value["tool"].string ?? "—")
                    LabeledContent("状态", value: SummonFormat.status(execStatus))
                    if let httpStatus { LabeledContent("HTTP 状态", value: String(httpStatus)) }
                    if let exitCode { LabeledContent("退出码", value: String(exitCode)) }
                    if let submitter = value["submitted_by"]["id"].string { LabeledContent("发起者", value: store.name(for: submitter)) }
                    if let targetRef = SummonReference(value["target"]) { LabeledContent("目标", value: store.label(targetRef)) }
                    if errCode != nil || errText != nil {
                        LabeledContent("错误信息", value: [errCode, errText].compactMap { $0 }.joined(separator: " · "))
                            .foregroundStyle(SummonTheme.warn)
                    }
                    if let outText, !outText.isEmpty {
                        Section("结果摘要") {
                            Text(String(outText.prefix(2000))).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                        }
                    }
                    DisclosureGroup("查看原始数据") {
                        Text(value.prettyPrinted).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                    }
                } else { Text(value.prettyPrinted).font(.system(.footnote, design: .monospaced)).textSelection(.enabled) }
            }
            .navigationTitle(store.label(ref))
            .task(id: store.protocolReady) {
                guard store.protocolReady else { return }
                do { value = try await store.read(ref); error = nil }
                catch { if !Task.isCancelled { self.error = error.localizedDescription } }
            }
        }
    }
}

struct SummonFileView: View {
    @Environment(SummonStore.self) private var store
    let ref: SummonReference
    var room: SummonReference? = nil
    @State private var value = SummonJSONValue.null
    @State private var text = ""
    @State private var cursor: String?
    @State private var selectedRevision: Int?
    @State private var preview: URL?
    @State private var editor = false
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        List {
            if let error { InlineError(message: error) }
            if let path = value["path"].string { LabeledContent("文件", value: path) }
            if let revision = value["revision"].int {
                let latest = value["latest_revision"].int ?? revision
                LabeledContent("版本", value: revision == latest ? "v\(revision)" : "v\(revision)（历史版本 · 最新 v\(latest)）")
            }
            if let spaceKind = value["space"]["kind"].string {
                LabeledContent("适用范围", value: spaceKind == "bot" ? "私有记忆/资料" : (spaceKind == "room" ? "本群共享资料" : spaceKind))
            }
            let revisions = value["revisions"].array ?? []
            if revisions.count > 1 {
                Section("版本历史") {
                    ForEach(revisions, id: \.prettyPrinted) { rev in
                        if let r = rev["revision"].int {
                            let latest = value["latest_revision"].int ?? value["revision"].int ?? r
                            Button(r == latest ? "v\(r)（当前正式版）" : "v\(r)（历史版本）") {
                                selectedRevision = (r == latest) ? nil : r
                                Task { await load() }
                            }.disabled(busy || r == value["revision"].int)
                        }
                    }
                }
            }
            let rawSources = value["sources"].array ?? []
            if !rawSources.isEmpty {
                Section("来源") {
                    ForEach(rawSources, id: \.prettyPrinted) { src in
                        if src["access"].string == "redacted" {
                            Text("受限来源（\(String(src["id"].stringValue.prefix(8)))）").foregroundStyle(.secondary)
                        } else if let sref = SummonReference(src) {
                            NavigationLink(store.label(sref)) { SummonReferenceView(ref: sref) }
                        }
                    }
                }
            }
            if !text.isEmpty { Text(text).textSelection(.enabled) }
            if value["content_status"].string == "unavailable" { Text("正文不可用").foregroundStyle(.secondary) }
            if cursor != nil { Button("读取后续正文") { Task { await load(append: true) } }.disabled(busy) }
            if value["url"].string != nil {
                Button("下载文件", systemImage: "arrow.down.circle") {
                    Task {
                        busy = true; defer { busy = false }
                        do {
                            if value["url"].string?.hasPrefix("/api/attachments/") == true {
                                let attachment = SummonAttachment(id: ref.id, name: value["name"].string ?? "附件",
                                                                  mimeType: value["mimeType"].string)
                                preview = try await store.attachmentFileURL(attachment)
                            } else { preview = try await store.downloadFile(id: ref.id, name: value["name"].string ?? "资料", revision: selectedRevision) }
                        } catch { self.error = error.localizedDescription }
                    }
                }.disabled(busy || !store.protocolReady)
            }
            if cursor == nil && value["path"].string != nil && value["content"].string != nil {
                Button("编辑资料", systemImage: "pencil") { editor = true }.disabled(busy || !store.protocolReady)
            }
            if let room, let record = store.room(id: room.id) {
                let pinned = record.pins?.contains(ref) == true
                Button(pinned ? "取消置顶" : "在群里置顶", systemImage: "pin") {
                    Task {
                        do { try await store.setPin(ref, in: record, remove: pinned) }
                        catch { self.error = error.localizedDescription }
                    }
                }.disabled(busy || !store.protocolReady)
            }
        }
        .navigationTitle(value["name"].string ?? "资料")
        .quickLookPreview($preview)
        .task(id: store.protocolReady) { if store.protocolReady { await load() } }
        .refreshable { await load() }
        .summonSheet(isPresented: $editor, onDismiss: { Task { await load() } }) {
            SummonFileEditor(before: value, original: text)
        }
    }

    private func load(append: Bool = false) async {
        guard !busy else { return }
        busy = true; error = nil
        defer { busy = false }
        do {
            let previousRevision = value["revision"].int
            var queryItems: [String] = []
            if append, let cursor { queryItems.append("cursor=" + SummonAPIClient.component(cursor)) }
            if let rev = selectedRevision { queryItems.append("revision=\(rev)") }
            let base = ref.path ?? "/api/files/\(SummonAPIClient.component(ref.id))"
            let page = try await store.request(path: queryItems.isEmpty ? base : base + "?" + queryItems.joined(separator: "&"))
            if append && page["revision"].int != previousRevision {
                throw SummonAPIError.http(409, "资料已修订，请刷新后读取。")
            }
            value = page; cursor = page["next_cursor"].string
            text = (append ? text : "") + (page["content"].string ?? "")
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}
