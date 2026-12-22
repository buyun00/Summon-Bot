import SwiftUI

struct RoomEditView: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let room: SummonRoom
    @State private var name = ""
    @State private var members: Set<String> = []
    @State private var initiativePolicy = "important_only"
    @State private var roomPresentation = "work"
    @State private var availableWorkspaces: [SummonJSONValue] = []
    @State private var attachedWorkspaceIDs: Set<String> = []
    @State private var workspacesLoaded = false
    @State private var busy = false
    @State private var error: String?

    private var selectableWorkspaces: [SummonJSONValue] {
        availableWorkspaces.filter { item in
            let id = item["id"].stringValue
            return !id.isEmpty && (item["write"].bool != false || attachedWorkspaceIDs.contains(id))
        }
    }

    @ViewBuilder
    private var workspaceSections: some View {
        if let rw = room.room_workspace {
            Section {
                Text(rw.path)
                    .summonFont(.caption)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            } header: {
                Text("群默认工作区（自动分配）")
            } footer: {
                Text("存放本群 Summon 协作文档（docs/）、参考资料（refs/）与临时产出（artifacts/），自动向 Pi 与工作引擎挂载开放。")
            }
        }
        if room.isGroup {
            Section {
                if !workspacesLoaded {
                    ProgressView()
                } else if selectableWorkspaces.isEmpty {
                    Text("暂无可选宿主机目录，可先在工作区设置中添加项目目录。")
                        .summonFont(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(selectableWorkspaces, id: \.prettyPrinted) { item in
                        let wsID = item["id"].stringValue
                        let wsName = item["name"].stringValue.isEmpty ? wsID : item["name"].stringValue
                        let wsPath = item["path"].stringValue
                        Toggle(isOn: Binding(get: { attachedWorkspaceIDs.contains(wsID) }, set: {
                            if $0 { attachedWorkspaceIDs.insert(wsID) } else { attachedWorkspaceIDs.remove(wsID) }
                        })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(wsName)
                                if !wsPath.isEmpty {
                                    Text(wsPath)
                                        .summonFont(.caption2)
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
            } header: {
                Text("附属项目工作区（代码/工程目录，可多选）")
            } footer: {
                Text("仅放干净的项目源码与工程资产，与群默认工作区同时挂载开放。")
            }
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                TextField("名称", text: $name)
                workspaceSections
                Section("主动探索与提醒策略") {
                    Picker("探索策略", selection: $initiativePolicy) {
                        Text("重要变化（默认）").tag("important_only")
                        Text("自然间隙提醒").tag("ambient")
                        Text("关闭探索与提醒").tag("off")
                    }
                }
                Section("界面展示方式") {
                    Picker("展示方式", selection: $roomPresentation) {
                        Text("工作模式（显示任务栏）").tag("work")
                        Text("随身陪伴（折叠任务栏）").tag("companion")
                    }
                }
                Section("成员") {
                    ForEach(store.bots) { bot in
                        Toggle(isOn: Binding(get: { members.contains(bot.id) }, set: {
                            if $0 { members.insert(bot.id) } else { members.remove(bot.id) }
                        })) {
                            Label { Text(bot.name) } icon: { MemberAvatar(bot: bot, size: 30) }
                        }
                    }
                }
                if let error { InlineError(message: error) }
            }
            .navigationTitle("编辑会话")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        busy = true
                        Task {
                            defer { busy = false }
                            do {
                                let orderedAttached: [String]? = room.isGroup && workspacesLoaded
                                    ? selectableWorkspaces.map { $0["id"].stringValue }.filter { attachedWorkspaceIDs.contains($0) }
                                    : nil
                                try await store.updateRoom(
                                    room,
                                    name: name,
                                    members: members.sorted(),
                                    initiativePolicy: initiativePolicy,
                                    roomPresentation: roomPresentation,
                                    attachedWorkspaceIDs: orderedAttached
                                )
                                dismiss()
                            }
                            catch { self.error = error.localizedDescription }
                        }
                    }.disabled(busy || !store.protocolReady)
                }
            }
            .onAppear {
                name = room.name
                members = Set(room.members)
                initiativePolicy = room.resolvedInitiativePolicy
                roomPresentation = room.resolvedRoomPresentation
                attachedWorkspaceIDs = Set((room.attached_workspaces ?? []).map(\.id))
            }
            .task(id: room.id) {
                guard room.isGroup else { workspacesLoaded = true; return }
                if let list = try? await store.list("/api/workspaces") {
                    availableWorkspaces = list
                }
                workspacesLoaded = true
            }
        }
    }
}
