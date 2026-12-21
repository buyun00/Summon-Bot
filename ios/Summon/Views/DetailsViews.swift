import SwiftUI

struct RoomDetailsView: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let roomID: String
    @State private var editing = false
    @State private var confirmsLeave = false
    @State private var deletingGroup = false
    @State private var leaving = false
    @State private var error: String?
    @State private var playbookExpanded = false
    @State private var playbookLoaded = false
    @State private var playbookSaving = false
    @State private var playbookText = ""
    @State private var playbookSavedText = ""
    @State private var playbookMtimeMs: Double?
    @State private var playbookUpdatedAt: String?
    @State private var playbookEntryCount = 0
    @State private var playbookNotice: String?
    @State private var playbookError: String?

    private var room: SummonRoom? { store.room(id: roomID) }
    private var playbookPath: String { "/api/rooms/\(SummonAPIClient.component(roomID))/memory" }
    private var playbookRevisionToken: Int {
        (store.roomMemoryRevisions[roomID] ?? 0) + (store.roomMemoryRevisions[""] ?? 0)
    }
    private var directBot: SummonBot? {
        guard let room, !room.isGroup else { return nil }
        return room.members.compactMap { store.bot(id: $0) }.first
    }
    private var canEdit: Bool {
        guard let room else { return false }
        return store.protocolReady && room.revision != nil
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 22) {
                if let room {
                    let roomRef = SummonReference(kind: "room", id: roomID)
                    roomHeader(room)
                    if room.isFocus && !room.isArchived {
                        focusLifecycleCard(room)
                    }
                    if room.isGroup && !room.isHub && !room.isMaintenance && !room.isFocus && !room.isArchived {
                        shelfPolicyCard(room)
                    }
                    if room.isHub {
                        let reminders = store.summonDetail["upcoming_reminders"].array ?? []
                        let prefs = store.summonDetail["surface_preferences"].array?.compactMap(\.string) ?? []
                        upcomingReminders(reminders, roomRef: roomRef)
                        surfacePreferences(prefs)
                    }
                    roomShortcuts(room, roomRef: roomRef)
                    if room.isGroup || directBot == nil {
                        memberGrid(room)
                    }
                    if room.room_workspace != nil || room.isGroup {
                        roomWorkspacesCard(room)
                    }

                    // Project Playbook ("项目活规矩") for regular project group rooms
                    if room.isProjectPlaybookRoom {
                        projectPlaybookCard(room)
                    }
                    pinnedItems(room)
                    if let error { InlineError(message: error) }
                    roomLifecycleActions(room)
                }
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 28)
        }
        .background(SummonTheme.background)
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("关闭", systemImage: "xmark") { dismiss() }
                    .labelStyle(.iconOnly)
            }
            if canEdit {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("编辑") { editing = true }
                }
            }
        }
        .summonSheet(isPresented: $editing) { if let room { RoomEditView(room: room) } }
        .task(id: "\(roomID):\(store.protocolReady)") {
            guard store.protocolReady, room?.isProjectPlaybookRoom == true else { return }
            await loadPlaybook(silent: true, preserveDirty: false)
        }
        .onChange(of: playbookRevisionToken) { _, _ in
            guard store.protocolReady, room?.isProjectPlaybookRoom == true else { return }
            Task { await loadPlaybook(silent: true, preserveDirty: true) }
        }
        .confirmationDialog(deletingGroup ? "删除后，所有成员都无法再打开这个群聊。" : "退出群聊？", isPresented: $confirmsLeave, titleVisibility: .visible) {
            Button(deletingGroup ? "删除群聊" : "退出群聊", role: .destructive) {
                guard let room, !leaving else { return }
                leaving = true
                Task {
                    defer { leaving = false }
                    do {
                        if deletingGroup { try await store.deleteGroup(room) }
                        else { try await store.leaveRoom(room) }
                        dismiss()
                    }
                    catch { self.error = error.localizedDescription }
                }
            }
        }
    }

    @ViewBuilder
    private func roomHeader(_ room: SummonRoom) -> some View {
        VStack(spacing: 12) {
            if let bot = directBot {
                MemberAvatar(bot: bot, size: 88, motion: store.botMotion(for: bot.id, in: roomID), animated: true)
            } else {
                RoomAvatar(room: room, size: 92, workingBotIDs: store.workingBotIDsForRoom(roomID), animated: !room.isArchived)
            }
            VStack(spacing: 4) {
                Text(room.name)
                    .summonFont(.title2, weight: .semibold)
                    .multilineTextAlignment(.center)
                Text(room.isHub ? "日常问答 · 动态卡片 · 定时提醒" : (room.isGroup ? "\(room.members.count) 位成员" : (directBot?.isPaused == true ? "已暂停" : "私聊 · 启用")))
                    .summonFont(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 8)
    }

    @ViewBuilder
    private func focusLifecycleCard(_ room: SummonRoom) -> some View {
        let suggested = room.attention?.promote_suggested == true
        VStack(alignment: .leading, spacing: 10) {
            Text(suggested ? "这个轻量主题已持续推进，可随时升级为正式群聊" : "当前为 Summon 主群下的轻量关注主题")
                .summonFont(.footnote, weight: .medium)
                .foregroundStyle(.primary)
            Text("升级为正式群聊会原地保留全部历史记录与工作区；不再关注时会自动温收纳进群助手。")
                .summonFont(.caption)
                .foregroundStyle(.secondary)
            HStack(spacing: 10) {
                Button {
                    guard canEdit, !leaving else { return }
                    leaving = true
                    Task {
                        defer { leaving = false }
                        do {
                            try await store.promoteRoom(room)
                            error = nil
                        } catch { self.error = error.localizedDescription }
                    }
                } label: {
                    Text("升级为正式群聊")
                        .summonFont(.footnote, weight: .semibold)
                        .foregroundStyle(SummonTheme.userBubbleText)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .background(SummonTheme.userBubble, in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(SummonPressStyle(compact: true))
                .disabled(!canEdit || leaving)

                if !room.isShelved {
                    Button {
                        guard canEdit, !leaving else { return }
                        leaving = true
                        Task {
                            defer { leaving = false }
                            do {
                                try await store.shelveRoom(room)
                                dismiss()
                            } catch { self.error = error.localizedDescription }
                        }
                    } label: {
                        Text("收下收纳")
                            .summonFont(.footnote, weight: .medium)
                            .foregroundStyle(.primary)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                            .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                    }
                    .buttonStyle(SummonPressStyle(compact: true))
                    .disabled(!canEdit || leaving)
                }
            }
            if suggested {
                Button("暂保持轻量，不再提醒") {
                    Task { try? await store.dismissPromoteSuggestion(room) }
                }
                .summonFont(.caption)
                .foregroundStyle(.secondary)
                .disabled(!store.protocolReady || leaving)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 18))
        .overlay {
            RoundedRectangle(cornerRadius: 18)
                .stroke(suggested ? SummonTheme.ok.opacity(0.55) : SummonTheme.bubbleStroke, lineWidth: 0.7)
        }
    }

    @ViewBuilder
    private func shelfPolicyCard(_ room: SummonRoom) -> some View {
        let current = room.resolvedShelfPolicy
        let options: [(String, String)] = [
            ("auto", "自动收纳"),
            ("pinned", "置顶常驻"),
            ("quiet_background", "后台静默"),
        ]
        let hint: String = {
            switch current {
            case "pinned": return "置顶在主列表顶部，永不自动收纳进群助手。"
            case "quiet_background": return "留在群助手静默运行，新消息与 Webhook 不顶回主列表。"
            default: return "有新动态时留在主列表，长期冷却后自动温收纳进群助手。"
            }
        }()
        VStack(alignment: .leading, spacing: 8) {
            Text("侧栏收纳策略")
                .summonFont(.subheadline, weight: .semibold)
            HStack(spacing: 6) {
                ForEach(options, id: \.0) { item in
                    let active = current == item.0
                    Button {
                        guard canEdit, !leaving, !active else { return }
                        leaving = true
                        Task {
                            defer { leaving = false }
                            do {
                                try await store.setRoomShelfPolicy(room, policy: item.0)
                                error = nil
                            } catch { self.error = error.localizedDescription }
                        }
                    } label: {
                        Text(item.1)
                            .summonFont(.caption, weight: active ? .semibold : .regular)
                            .foregroundStyle(active ? Color(uiColor: .systemBackground) : .primary)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                            .background(active ? Color.primary : SummonTheme.surface, in: RoundedRectangle(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                    .disabled(!canEdit || leaving)
                }
            }
            Text(hint)
                .summonFont(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
    }

    @ViewBuilder
    private func upcomingReminders(_ reminders: [SummonJSONValue], roomRef: SummonReference) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("待触发提醒（\(reminders.count)）")
                    .summonFont(.footnote, weight: .semibold)
                    .foregroundStyle(.secondary)
                Spacer()
                NavigationLink("管理") {
                    SummonObjectList(section: .wakeups, space: roomRef)
                }
                .summonFont(.caption)
            }
            if reminders.isEmpty {
                Text("暂无待触发提醒。平时直接说“几天后提醒我…”即可。")
                    .summonFont(.footnote)
                    .foregroundStyle(.tertiary)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 12))
            } else {
                VStack(spacing: 8) {
                    ForEach(Array(reminders.enumerated()), id: \.offset) { _, item in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item["note"].string?.isEmpty == false ? item["note"].stringValue : "定时提醒")
                                .summonFont(.subheadline, weight: .medium)
                            Text(SummonFormat.time(item["at"].string))
                                .summonFont(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func surfacePreferences(_ prefs: [String]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("已记住的上浮偏好")
                .summonFont(.footnote, weight: .semibold)
                .foregroundStyle(.secondary)
            if prefs.isEmpty {
                Text("暂无记录。对任意通知卡点「少推这类」或在对话里交代，系统会自动记住。")
                    .summonFont(.footnote)
                    .foregroundStyle(.tertiary)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 12))
            } else {
                VStack(spacing: 8) {
                    ForEach(prefs, id: \.self) { rule in
                        HStack(spacing: 8) {
                            Text(rule)
                                .summonFont(.footnote)
                                .foregroundStyle(.primary)
                            Spacer(minLength: 6)
                            Button {
                                Task {
                                    do { try await store.removeSurfacePreference(rule) }
                                    catch { self.error = error.localizedDescription }
                                }
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                        }
                        .padding(10)
                        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                    }
                }
            }
        }
        .task(id: roomID) {
            _ = try? await store.loadSummonDetail()
        }
    }

    @ViewBuilder
    private func roomShortcuts(_ room: SummonRoom, roomRef: SummonReference) -> some View {
        HStack(spacing: 10) {
            if let bot = directBot {
                quickActionTile("Bot 设置", symbol: "slider.horizontal.3") {
                    BotDetailsView(botID: bot.id)
                }
            }
            quickActionTile(room.isGroup ? "群资料" : "资料", symbol: "folder") {
                SummonObjectList(section: .files, space: roomRef)
            }
            quickActionTile("提醒", symbol: "clock") {
                SummonObjectList(section: .wakeups, space: roomRef)
            }
            quickActionTile("执行", symbol: "terminal") {
                SummonObjectList(section: .executions, space: roomRef)
            }
            quickActionTile("Webhook", symbol: "bolt.horizontal") {
                RoomWebhooksView(roomID: roomID)
            }
        }
    }

    @ViewBuilder
    private func memberGrid(_ room: SummonRoom) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("成员")
                    .summonFont(.footnote, weight: .semibold)
                    .foregroundStyle(.secondary)
                Spacer()
                Text("\(room.members.count)")
                    .summonFont(.caption)
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 6)

            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12), count: 4), spacing: 16) {
                ForEach(room.members, id: \.self) { id in
                    memberTile(id: id)
                }
                if canEdit {
                    Button { editing = true } label: {
                        VStack(spacing: 7) {
                            ZStack {
                                Circle()
                                    .fill(SummonTheme.surface)
                                    .frame(width: 48, height: 48)
                                Circle()
                                    .strokeBorder(SummonTheme.hairline, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
                                    .frame(width: 48, height: 48)
                                Image(systemName: "plus")
                                    .font(.system(size: 18, weight: .medium))
                                    .foregroundStyle(.secondary)
                            }
                            Text("管理")
                                .summonFont(.caption2)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(SummonPressStyle(compact: true))
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 16)
            .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 22))
            .overlay { RoundedRectangle(cornerRadius: 22).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
        }
    }

    @ViewBuilder
    private func roomWorkspacesCard(_ room: SummonRoom) -> some View {
        let attached = room.attached_workspaces ?? []
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("双工作区")
                    .summonFont(.footnote, weight: .semibold)
                    .foregroundStyle(.secondary)
                Spacer()
                if room.isGroup && canEdit {
                    Button("配置") { editing = true }
                        .summonFont(.caption)
                }
            }
            .padding(.horizontal, 6)

            VStack(alignment: .leading, spacing: 10) {
                if let rw = room.room_workspace {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("群默认工作区（文档/参考/产出）")
                            .summonFont(.caption2, weight: .semibold)
                            .foregroundStyle(.secondary)
                        Text(rw.path)
                            .summonFont(.caption)
                            .foregroundStyle(.primary)
                            .textSelection(.enabled)
                    }
                }
                if room.isGroup {
                    if room.room_workspace != nil {
                        Rectangle().fill(SummonTheme.hairline).frame(height: 0.6)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        Text("附属项目工作区（代码/工程）")
                            .summonFont(.caption2, weight: .semibold)
                            .foregroundStyle(.secondary)
                        if attached.isEmpty {
                            Text("未挂载（当前仅使用群默认工作区）")
                                .summonFont(.caption)
                                .foregroundStyle(.tertiary)
                        } else {
                            ForEach(attached) { ws in
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(ws.name)
                                        .summonFont(.caption, weight: .semibold)
                                        .foregroundStyle(.primary)
                                    Text(ws.path)
                                        .summonFont(.caption2)
                                        .foregroundStyle(.secondary)
                                        .textSelection(.enabled)
                                }
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 20))
            .overlay { RoundedRectangle(cornerRadius: 20).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
        }
    }

    @ViewBuilder
    private func pinnedItems(_ room: SummonRoom) -> some View {
        let pins = room.pins ?? []
        if !pins.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("置顶")
                        .summonFont(.footnote, weight: .semibold)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Text("\(pins.count)")
                        .summonFont(.caption)
                        .foregroundStyle(.tertiary)
                }
                .padding(.horizontal, 6)

                VStack(spacing: 0) {
                    ForEach(Array(pins.enumerated()), id: \.element) { index, ref in
                        HStack(spacing: 10) {
                            NavigationLink { SummonReferenceView(ref: ref) } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: "pin.fill")
                                        .font(.system(size: 12))
                                        .foregroundStyle(SummonTheme.ok)
                                    Text(store.label(ref))
                                        .summonFont(.subheadline)
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Spacer()
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)

                            Button {
                                Task {
                                    do { try await store.setPin(ref, in: room, remove: true) }
                                    catch { self.error = error.localizedDescription }
                                }
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.system(size: 16))
                                    .foregroundStyle(.tertiary)
                            }
                            .buttonStyle(.plain)
                            .disabled(!store.protocolReady)
                            .accessibilityLabel("取消置顶")
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        if index < pins.count - 1 {
                            Rectangle()
                                .fill(SummonTheme.hairline)
                                .frame(height: 0.6)
                                .padding(.leading, 36)
                        }
                    }
                }
                .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 20))
                .overlay { RoundedRectangle(cornerRadius: 20).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
            }
        }
    }

    @ViewBuilder
    private func roomLifecycleActions(_ room: SummonRoom) -> some View {
        if room.isShelved {
            Button {
                guard !leaving else { return }
                leaving = true
                Task {
                    defer { leaving = false }
                    do {
                        try await store.unshelveRoom(room)
                        error = nil
                    } catch { self.error = error.localizedDescription }
                }
            } label: {
                Text(room.isFocus ? "拉回主群下拉" : "拉回主列表")
                    .summonFont(.subheadline, weight: .medium)
                    .foregroundStyle(.primary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
            }
            .buttonStyle(SummonPressStyle())
            .disabled(!canEdit || leaving)
            .padding(.top, 6)
        }

        if room.archivable == true && room.isArchived {
            Button {
                guard !leaving else { return }
                leaving = true
                Task {
                    defer { leaving = false }
                    do {
                        try await store.restoreRoom(room)
                        dismiss()
                    }
                    catch { self.error = error.localizedDescription }
                }
            } label: {
                Text("移出停用")
                    .summonFont(.subheadline, weight: .medium)
                    .foregroundStyle(.primary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
            }
            .buttonStyle(SummonPressStyle())
            .disabled(!canEdit || leaving)
            .padding(.top, 6)
        }

        // Destructive leave button
        if room.isGroup && room.members.contains("user") {
            Button { deletingGroup = false; confirmsLeave = true } label: {
                Text("退出群聊")
                    .summonFont(.subheadline, weight: .medium)
                    .foregroundStyle(.red)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(Color.red.opacity(0.09), in: RoundedRectangle(cornerRadius: 16))
            }
            .buttonStyle(SummonPressStyle())
            .disabled(!canEdit || leaving)
            .padding(.top, 6)
        }
        if room.deletable == true {
            Button("删除群聊", role: .destructive) { deletingGroup = true; confirmsLeave = true }
                .disabled(!canEdit || leaving)
        }
    }

    private func projectPlaybookCard(_ room: SummonRoom) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    withAnimation(.easeInOut(duration: 0.18)) { playbookExpanded.toggle() }
                    if playbookExpanded && !playbookLoaded && store.protocolReady {
                        Task { await loadPlaybook(silent: true, preserveDirty: true) }
                    }
                } label: {
                    HStack(spacing: 8) {
                        Text("项目活规矩")
                            .summonFont(.subheadline, weight: .semibold)
                            .foregroundStyle(.primary)
                        Spacer()
                        Text(playbookLoaded ? (playbookEntryCount > 0 ? "\(playbookEntryCount) 条" : "未记录") : "读取中…")
                            .summonFont(.caption)
                            .foregroundStyle(.secondary)
                        Image(systemName: playbookExpanded ? "chevron.down" : "chevron.right")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.tertiary)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if playbookExpanded {
                    playbookEditor(archived: room.isArchived)
                }
            }
            .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 22))
            .overlay { RoundedRectangle(cornerRadius: 22).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
        }
    }

    @ViewBuilder
    private func playbookEditor(archived: Bool) -> some View {
        Rectangle()
            .fill(SummonTheme.hairline)
            .frame(height: 0.6)
            .padding(.horizontal, 14)

        VStack(alignment: .leading, spacing: 10) {
            Text(archived ? "该群聊已停用封存，当前仅支持只读查看；移出停用后可继续编辑。" : "仅本群与工作引擎共读（线上基线、生效口径、探针避坑），随时可手改，后台做梦不会覆盖你的最新手改。")
                .summonFont(.caption)
                .foregroundStyle(.secondary)

            ZStack(alignment: .topLeading) {
                if playbookText.isEmpty {
                    Text("## 项目基线与现状\n- [topic] 线上版本、部署路径或架构锚点\n\n## 实操避坑与探针口径\n- [topic] 节点真名、固定探针号或避坑要点")
                        .summonFont(.footnote)
                        .foregroundStyle(.tertiary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 10)
                        .allowsHitTesting(false)
                }
                TextEditor(text: $playbookText)
                    .scrollContentBackground(.hidden)
                    .summonFont(.footnote)
                    .frame(minHeight: 150)
                    .padding(6)
                    .disabled(archived || !playbookLoaded || playbookSaving)
            }
            .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).stroke(SummonTheme.hairline, lineWidth: 0.7) }

            if !archived {
                HStack(alignment: .center, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(playbookMetaText)
                            .summonFont(.caption2)
                            .foregroundStyle(.secondary)
                        Text("\(playbookText.count) / 8000 字")
                            .summonFont(.caption2)
                            .foregroundStyle(playbookText.count > 8000 ? SummonTheme.warn : .secondary)
                    }
                    Spacer(minLength: 8)
                    Button {
                        savePlaybook()
                    } label: {
                        Text(playbookSaving ? "保存中…" : "保存活规矩")
                            .summonFont(.caption, weight: .semibold)
                            .foregroundStyle(SummonTheme.userBubbleText)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .background(SummonTheme.userBubble, in: Capsule())
                    }
                    .buttonStyle(SummonPressStyle(compact: true))
                    .disabled(!store.protocolReady || !playbookLoaded || playbookSaving)
                    .opacity(!store.protocolReady || !playbookLoaded || playbookSaving ? 0.5 : 1)
                }
            }

            if let playbookNotice {
                Text(playbookNotice)
                    .summonFont(.caption)
                    .foregroundStyle(SummonTheme.ok)
            }
            if let playbookError {
                InlineError(message: playbookError)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
    }

    private var playbookMetaText: String {
        guard playbookLoaded else { return "正在读取…" }
        if let updated = playbookUpdatedAt, !updated.isEmpty {
            return "最近更新：\(SummonFormat.time(updated))"
        }
        return "尚未记录（群内成员调用 record_memory 或后台沉淀会自动写入）"
    }

    private func applyPlaybookResponse(_ res: SummonJSONValue, preserveDirty: Bool) {
        let serverContent = res["content"].stringValue
        let dirty = playbookLoaded && playbookText != playbookSavedText
        if preserveDirty && dirty {
            return
        }
        playbookMtimeMs = res["mtime_ms"].double ?? 0
        playbookUpdatedAt = res["updated_at"].string
        playbookEntryCount = res["entry_count"].int ?? 0
        playbookSavedText = serverContent
        playbookText = serverContent
        playbookLoaded = true
    }

    private func loadPlaybook(silent: Bool, preserveDirty: Bool) async {
        do {
            let res = try await store.request(path: playbookPath)
            applyPlaybookResponse(res, preserveDirty: preserveDirty)
            if !silent { playbookError = nil }
        } catch {
            if !Task.isCancelled && !silent {
                playbookError = error.localizedDescription
            }
        }
    }

    private func savePlaybook() {
        guard store.protocolReady, playbookLoaded, !playbookSaving else { return }
        playbookSaving = true
        playbookError = nil
        playbookNotice = nil
        let payloadText = playbookText
        let expected = playbookMtimeMs
        Task {
            defer { playbookSaving = false }
            do {
                var body: [String: SummonJSONValue] = ["content": .string(payloadText)]
                if let expected { body["expected_mtime_ms"] = .number(expected) }
                let saved = try await store.request(path: playbookPath, method: "PUT", body: .object(body))
                applyPlaybookResponse(saved, preserveDirty: false)
                playbookNotice = playbookText.isEmpty ? "项目活规矩已清空" : "项目活规矩已保存（本群与工作引擎同步生效）"
            } catch {
                if !Task.isCancelled {
                    playbookError = error.localizedDescription
                    if case SummonAPIError.http(409, _, _) = error {
                        await loadPlaybook(silent: true, preserveDirty: false)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func memberTile(id: String) -> some View {
        if id == "user" {
            VStack(spacing: 7) {
                OwnerAvatarView(
                    name: store.userAvatarFallbackName,
                    signedIn: store.hasOwnerIdentity,
                    size: 48,
                    avatarPath: store.userProfile?.normalizedAvatarPath
                )
                    .overlay { Circle().strokeBorder(SummonTheme.bubbleStroke, lineWidth: 0.8) }
                Text(store.name(for: id))
                    .summonFont(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
        } else if let bot = store.bot(id: id) {
            NavigationLink { BotDetailsView(botID: id) } label: {
                VStack(spacing: 7) {
                    MemberAvatar(bot: bot, size: 48, motion: store.botMotion(for: bot.id, in: roomID), animated: !bot.isPaused)
                        .opacity(bot.isPaused ? 0.45 : 1)
                    Text(bot.name)
                        .summonFont(.caption2, weight: .medium)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(SummonPressStyle(compact: true))
        } else {
            VStack(spacing: 7) {
                Circle()
                    .fill(SummonTheme.surface)
                    .frame(width: 48, height: 48)
                    .overlay {
                        Text(String(store.name(for: id).prefix(1)))
                            .summonFont(.subheadline, weight: .medium)
                            .foregroundStyle(.secondary)
                    }
                Text(store.name(for: id))
                    .summonFont(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
        }
    }

    private func quickActionTile<Destination: View>(_ title: String, symbol: String, @ViewBuilder destination: () -> Destination) -> some View {
        NavigationLink(destination: destination) {
            VStack(spacing: 7) {
                Image(systemName: symbol)
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(.primary)
                Text(title)
                    .summonFont(.caption, weight: .medium)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)
            .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 18))
            .overlay { RoundedRectangle(cornerRadius: 18).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
        }
        .buttonStyle(SummonPressStyle(compact: true))
    }
}

private struct RoomEditView: View {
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

    var body: some View {
        NavigationStack {
            Form {
                TextField("名称", text: $name)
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
