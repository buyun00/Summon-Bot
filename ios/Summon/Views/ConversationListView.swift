import SwiftUI

private enum ConversationRoute: Hashable {
    case room(String)
    case newGroup
    case hidden
}

private enum HomeSheet: Identifiable {
    case panel
    case settings
    case quota(String)
    case archived
    case roomDetails(String)
    var id: String {
        switch self {
        case .panel: "panel"
        case .settings: "settings"
        case .quota(let role): "quota:\(role)"
        case .archived: "archived"
        case .roomDetails(let id): "room:\(id)"
        }
    }
}

struct ConversationListView: View {
    @Environment(SummonStore.self) var store
    @Environment(SummonAppUpdater.self) private var updater
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(SummonDisplayKey.appearance) private var appearanceRaw = SummonAppearance.system.rawValue
    @State private var path: [ConversationRoute] = []
    @State private var query = ""
    @State private var org = HomeOrganization()
    @State private var loadedEndpoint: String?
    @State private var showProfileMenu = false
    @State private var activeSheet: HomeSheet?
    @State private var newFolderAlert = false
    @State private var newFolderName = ""
    @State private var pendingMoveKey: String?
    @State private var renamingFolder: HomeFolder?
    @State private var renameFolderText = ""
    @State private var archiveTargetRoom: SummonRoom?
    @State private var showArchiveConfirm = false
    @State private var focusDropdownOpen = true
    @State private var assistantQuery = ""
    @State private var openingPush = false
    @FocusState private var searchFocused: Bool

    private var visibleEntries: [HomeEntry] {
        let hidden = Set(org.hiddenKeys)
        return allEntries.filter { !hidden.contains($0.key) }
    }

    private var hiddenEntries: [HomeEntry] {
        let hidden = Set(org.hiddenKeys)
        return allEntries.filter { hidden.contains($0.key) }
    }

    private var assistantRooms: [SummonRoom] {
        (store.shelvedRooms + store.archivedRooms)
            .filter(\.isGroup)
            .sorted { a, b in
                let da = a.lastMessage?.createdAt ?? a.updatedAt ?? a.shelved_at ?? a.archived_at ?? a.createdAt ?? ""
                let db = b.lastMessage?.createdAt ?? b.updatedAt ?? b.shelved_at ?? b.archived_at ?? b.createdAt ?? ""
                if da != db { return da > db }
                return a.name.localizedStandardCompare(b.name) == .orderedAscending
            }
    }

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var filteredEntries: [HomeEntry] {
        guard !trimmedQuery.isEmpty else { return visibleEntries }
        let existingIDs = Set(visibleEntries.map(\.roomID))
        let extraAssistant = assistantRooms.filter { !existingIDs.contains($0.id) }.map { room -> HomeEntry in
            let last = room.lastMessage
            let summary = last.map { "\(store.name(for: $0))：\($0.previewText)" } ?? (room.isArchived ? "已停用" : "已收纳")
            let date = last?.createdAt ?? room.updatedAt ?? room.shelved_at ?? room.archived_at ?? room.createdAt ?? ""
            let cleanFull = SummonMarkdown.stripMarkdown(last?.content ?? "", singleLine: false)
            return HomeEntry(
                key: "room:\(room.id)",
                nodeID: "",
                nodeName: "",
                room: room,
                title: room.name,
                preview: summary,
                fullPreview: cleanFull.isEmpty ? summary : cleanFull,
                timestamp: SummonFormat.time(last?.createdAt),
                sortDate: date,
                isHub: false,
                isSystem: room.isMaintenance,
                isFocus: room.isFocus,
                isShelved: room.isShelved,
                isArchived: room.isArchived,
                isWorking: false
            )
        }
        return (visibleEntries + extraAssistant).filter {
            $0.title.localizedCaseInsensitiveContains(trimmedQuery) ||
            $0.preview.localizedCaseInsensitiveContains(trimmedQuery)
        }
    }

    private var hubEntry: HomeEntry? {
        guard trimmedQuery.isEmpty else { return nil }
        if let activeNode = store.activeNodeID,
           let matched = visibleEntries.first(where: { $0.isHub && ($0.nodeID.isEmpty || $0.nodeID == activeNode) }) {
            return matched
        }
        return visibleEntries.first(where: \.isHub)
    }

    private var focusEntries: [HomeEntry] {
        guard trimmedQuery.isEmpty else { return [] }
        let hubNode = hubEntry?.nodeID ?? ""
        return visibleEntries
            .filter { $0.isFocus && (hubNode.isEmpty || $0.nodeID.isEmpty || $0.nodeID == hubNode) }
            .sorted { a, b in
                if a.isWorking != b.isWorking { return a.isWorking }
                let pa = a.room.pending_prompt != nil
                let pb = b.room.pending_prompt != nil
                if pa != pb { return pa }
                let ea = a.room.attention?.energy ?? 0
                let eb = b.room.attention?.energy ?? 0
                if ea != eb { return ea > eb }
                return a.sortDate > b.sortDate
            }
    }

    private var nonHubProjectVisible: [HomeEntry] {
        visibleEntries.filter { !$0.isHub && !$0.isFocus }
    }

    private var pinnedEntries: [HomeEntry] {
        guard trimmedQuery.isEmpty else { return [] }
        let byKey = Dictionary(uniqueKeysWithValues: nonHubProjectVisible.map { ($0.key, $0) })
        let serverPinnedKeys = Set(nonHubProjectVisible.filter { !$0.isSystem && $0.room.isPinnedByPolicy }.map(\.key))
        let byLocalOrder = org.pinnedKeys.compactMap { byKey[$0] }.filter { $0.isSystem || serverPinnedKeys.contains($0.key) }
        let localSet = Set(byLocalOrder.map(\.key))
        let serverExtra = nonHubProjectVisible.filter { !$0.isSystem && $0.room.isPinnedByPolicy && !localSet.contains($0.key) }
        return byLocalOrder + serverExtra
    }

    private var unpinnedEntries: [HomeEntry] {
        guard trimmedQuery.isEmpty else { return filteredEntries }
        let pinned = Set(pinnedEntries.map(\.key))
        return nonHubProjectVisible.filter { !pinned.contains($0.key) }
    }

    private var defaultFolderEntries: [HomeEntry] {
        let assigned = Set(org.folders.flatMap(\.keys))
        return unpinnedEntries.filter { !assigned.contains($0.key) && !$0.isSystem }
    }

    private var systemFolderEntries: [HomeEntry] {
        let assigned = Set(org.folders.flatMap(\.keys))
        return unpinnedEntries.filter { !assigned.contains($0.key) && $0.isSystem }
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            conversationNavigation
            if showProfileMenu {
                Color.black.opacity(0.18)
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture {
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.14)) {
                            showProfileMenu = false
                        }
                    }
                    .transition(.opacity)
                    .zIndex(10)

                profileMenu
                    .background(SummonTheme.surfaceElevated, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 20, style: .continuous)
                            .strokeBorder(SummonTheme.bubbleStroke, lineWidth: 0.8)
                    }
                    .shadow(color: Color.black.opacity(0.16), radius: 20, x: 0, y: 8)
                    .padding(.top, 52)
                    .padding(.leading, 16)
                    .transition(.opacity.combined(with: .scale(scale: 0.94, anchor: .topLeading)))
                    .zIndex(11)
            }
        }
        .alert("确认停用并封存群聊", isPresented: $showArchiveConfirm) {
            Button("确认停用", role: .destructive) {
                let target = archiveTargetRoom
                archiveTargetRoom = nil
                if let target {
                    Task { try? await store.archiveRoom(target) }
                }
            }
            Button("取消", role: .cancel) { archiveTargetRoom = nil }
        } message: {
            if let room = archiveTargetRoom {
                Text(archiveConfirmMessage(for: room))
            }
        }
    }

    private var conversationNavigation: some View {
        NavigationStack(path: $path) {
            conversationList
                .navigationDestination(for: ConversationRoute.self) { route in
                    switch route {
                    case .room(let id):
                        ChatView(roomID: id, onJumpRoom: { targetID in
                            openRoom(targetID)
                        }).id([store.activeNodeID, id])
                    case .newGroup:
                        NewGroupDraftView { room in
                            path = [.room(room.id)]
                        }
                    case .hidden:
                        HiddenConversationsView(entries: hiddenEntries) { key in
                            org.setHidden(key, hidden: false)
                        }
                    }
                }
                .onAppear {
                    if loadedEndpoint != store.settings.baseURL {
                        loadedEndpoint = store.settings.baseURL
                        org = HomeOrganization.load(for: store.settings.baseURL)
                    }
                }
                .onChange(of: store.settings.baseURL) { _, newURL in
                    loadedEndpoint = newURL
                    org = HomeOrganization.load(for: newURL)
                }
                .onChange(of: org) { _, updated in
                    updated.save(for: store.settings.baseURL)
                }
                .onChange(of: [SummonPush.shared.destinationNodeID, SummonPush.shared.destinationRoomID], initial: true) { _, _ in openNotification() }
                .onChange(of: store.onlineNodes.map(\.id)) { _, _ in openNotification() }
                .onChange(of: store.protocolReady) { _, _ in openNotification() }
                .onChange(of: store.isConnected) { _, connected in if connected { openNotification() } }
                .onChange(of: store.settings) { old, new in
                    if old.baseURL != new.baseURL { path = [] }
                }
                .alert("新建分组", isPresented: $newFolderAlert) {
                    TextField("分组名称（如 Tech、工作）", text: $newFolderName)
                    Button("取消", role: .cancel) { pendingMoveKey = nil; newFolderName = "" }
                    Button("创建") {
                        if let folder = org.createFolder(named: newFolderName), let key = pendingMoveKey {
                            org.move(key, toFolder: folder.id)
                        }
                        pendingMoveKey = nil
                        newFolderName = ""
                    }
                }
                .alert("重命名分组", isPresented: Binding(get: { renamingFolder != nil }, set: { if !$0 { renamingFolder = nil } })) {
                    TextField("分组名称", text: $renameFolderText)
                    Button("取消", role: .cancel) { renamingFolder = nil }
                    Button("保存") {
                        if let folder = renamingFolder { org.renameFolder(id: folder.id, to: renameFolderText) }
                        renamingFolder = nil
                    }
                }
                .summonSheet(item: $activeSheet) { sheet in
                    profileSheet(sheet)
                }
        }
    }

    private var conversationList: some View {
        List {
            nodeFilter
            if store.isLoading && store.bots.isEmpty || store.protocolNotice != nil || store.errorMessage != nil || (!store.isConnected && !store.bots.isEmpty) {
                connectionStatus
                    .listRowInsets(EdgeInsets(top: 6, leading: 20, bottom: 8, trailing: 20))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
            hubRow
            if !pinnedEntries.isEmpty {
                pinnedGrid
                    .listRowInsets(EdgeInsets(top: 10, leading: 20, bottom: 16, trailing: 20))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
            }
            folderRows
            emptyListMessage
            Color.clear
                .frame(height: 16)
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, 10)
        .scrollContentBackground(.hidden)
        .background(SummonTheme.background)
        .scrollDismissesKeyboard(.interactively)
        .scrollEdgeEffectStyle(.soft, for: .all)
        .refreshable { await store.refresh() }
        .overlay(alignment: .top) {
            LinearGradient(
                stops: [
                    .init(color: SummonTheme.background.opacity(0.95), location: 0.0),
                    .init(color: SummonTheme.background.opacity(0.68), location: 0.56),
                    .init(color: SummonTheme.background.opacity(0.0), location: 1.0)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: 108)
            .ignoresSafeArea(edges: .top)
            .allowsHitTesting(false)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { bottomSearchBar }
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .toolbar {
            conversationToolbar
        }
    }

    @ViewBuilder
    private var nodeFilter: some View {
        if store.hubNodes.count > 1 || !store.offlineNodes.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    Button {
                        store.filterNodeID = nil
                    } label: {
                        Text("全部 \(store.onlineNodes.count)")
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, 12).padding(.vertical, 6)
                            .background(store.filterNodeID == nil ? Color.primary : SummonTheme.surface, in: Capsule())
                            .foregroundStyle(store.filterNodeID == nil ? Color(uiColor: .systemBackground) : .primary)
                    }
                    .buttonStyle(.plain)
                    ForEach(store.onlineNodes) { node in
                        Button {
                            store.filterNodeID = node.id
                        } label: {
                            HStack(spacing: 5) {
                                Circle().fill(Color.green).frame(width: 6, height: 6)
                                Text(node.name)
                            }
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, 12).padding(.vertical, 6)
                            .background(store.filterNodeID == node.id ? Color.primary : SummonTheme.surface, in: Capsule())
                            .foregroundStyle(store.filterNodeID == node.id ? Color(uiColor: .systemBackground) : .primary)
                        }
                        .buttonStyle(.plain)
                    }
                    ForEach(store.offlineNodes) { node in
                        HStack(spacing: 5) {
                            Circle().fill(Color.secondary.opacity(0.45)).frame(width: 6, height: 6)
                            Text("\(node.name) · 离线")
                        }
                        .font(.caption)
                        .padding(.horizontal, 12).padding(.vertical, 6)
                        .background(SummonTheme.surface.opacity(0.55), in: Capsule())
                        .foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 20)
            }
            .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 6, trailing: 0))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
        }
    }

    @ViewBuilder
    private var hubRow: some View {
        if let hubEntry {
            let items = focusEntries
            let anyRunning = items.contains(where: \.isWorking)
            VStack(alignment: .leading, spacing: 4) {
                Button { openEntry(hubEntry) } label: {
                    hubEntryLabel(
                        hubEntry,
                        focusCount: items.count,
                        anyFocusRunning: anyRunning,
                        focusExpanded: focusDropdownOpen
                    ) {
                        withAnimation(reduceMotion ? nil : .spring(response: 0.25, dampingFraction: 0.86)) {
                            focusDropdownOpen.toggle()
                        }
                    }
                }
                .buttonStyle(SummonPressStyle(compact: true))
                .contextMenu {
                    entryContextMenu(hubEntry)
                } preview: {
                    entryPreviewCard(hubEntry)
                }

                if !items.isEmpty && focusDropdownOpen {
                    HStack(alignment: .top, spacing: 10) {
                        Rectangle()
                            .fill(SummonTheme.hairline)
                            .frame(width: 1)
                            .padding(.vertical, 4)
                        VStack(alignment: .leading, spacing: 2) {
                            ForEach(items) { focus in
                                let dotColor: Color = focus.isWorking
                                    ? Color.accentColor
                                    : (focus.room.pending_prompt != nil ? Color.orange : Color.secondary.opacity(0.45))
                                Button { openEntry(focus) } label: {
                                    HStack(spacing: 9) {
                                        Circle()
                                            .fill(dotColor)
                                            .frame(width: 6, height: 6)
                                        Text(focus.title)
                                            .summonFont(.footnote, weight: .medium)
                                            .foregroundStyle(.primary)
                                            .lineLimit(1)
                                            .truncationMode(.tail)
                                        Spacer(minLength: 4)
                                    }
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 7)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .contextMenu {
                                    entryContextMenu(focus)
                                } preview: {
                                    entryPreviewCard(focus)
                                }
                            }
                        }
                    }
                    .padding(.leading, 18)
                    .padding(.trailing, 4)
                    .padding(.top, 2)
                }
            }
            .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 10, trailing: 16))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
        }
    }

    @ViewBuilder
    private var folderRows: some View {
        if !trimmedQuery.isEmpty {
            ForEach(filteredEntries) { entry in
                conversationRowCell(entry)
            }
        } else {
            defaultFolderRows
            ForEach(org.folders) { folder in
                let folderKeys = Set(folder.keys)
                let entries = unpinnedEntries.filter { folderKeys.contains($0.key) }
                folderHeaderRow(id: folder.id, title: folder.name, customFolder: folder)
                if !org.isCollapsed(folder.id) {
                    if entries.isEmpty {
                        Text("长按任意群聊可移动到此分组")
                            .summonFont(.caption)
                            .foregroundStyle(.tertiary)
                            .listRowInsets(EdgeInsets(top: 8, leading: 22, bottom: 14, trailing: 22))
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                    } else {
                        ForEach(entries) { entry in
                            conversationRowCell(entry)
                        }
                    }
                }
            }

            if !systemFolderEntries.isEmpty {
                folderHeaderRow(id: "__system__", title: "系统", customFolder: nil)
                if !org.isCollapsed("__system__") {
                    ForEach(systemFolderEntries) { entry in
                        conversationRowCell(entry)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var defaultFolderRows: some View {
        if !defaultFolderEntries.isEmpty || !assistantRooms.isEmpty {
            folderHeaderRow(id: defaultFolderID, title: "群聊", customFolder: nil)
            if !org.isCollapsed(defaultFolderID) {
                ForEach(defaultFolderEntries) { entry in
                    conversationRowCell(entry)
                }
                if !assistantRooms.isEmpty {
                    Button { activeSheet = .archived } label: {
                        HStack(spacing: 12) {
                            ZStack {
                                Circle().fill(SummonTheme.surface).frame(width: 44, height: 44)
                                Image(systemName: "archivebox").font(.system(size: 18, weight: .medium)).foregroundStyle(.secondary)
                            }
                            VStack(alignment: .leading, spacing: 3) {
                                HStack {
                                    Text("群助手")
                                        .summonFont(.body, weight: .medium)
                                        .foregroundStyle(.primary)
                                    Spacer()
                                    Text("\(assistantRooms.count)")
                                        .summonFont(.caption2, weight: .medium)
                                        .foregroundStyle(.secondary)
                                }
                                Text(assistantRooms.prefix(3).map(\.name).joined(separator: "、"))
                                    .summonFont(.footnote)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                        }
                        .padding(.vertical, 6)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 4, trailing: 20))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                }
            }
        }
    }

    @ViewBuilder
    private var emptyListMessage: some View {
        if allEntries.isEmpty && assistantRooms.isEmpty && !store.isLoading && store.protocolReady {
            ContentUnavailableView {
                Label("你的工作空间", systemImage: "bubble.left.and.bubble.right")
            } description: {
                Text(store.errorMessage == nil ? "点击右上角 +，说出你想建的群，立即组建专属团队。" : "暂时无法获取记录，请检查服务连接。")
            } actions: {
                Button("新建群聊") { path.append(.newGroup) }.buttonStyle(.glass)
                Button("连接设置") { openProfileSheet(.settings) }
            }
            .padding(.top, 70)
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
        } else if filteredEntries.isEmpty && !trimmedQuery.isEmpty {
            ContentUnavailableView.search(text: trimmedQuery)
                .padding(.top, 50)
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
        }
    }

    @ToolbarContentBuilder
    private var conversationToolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button {
                if !showProfileMenu { searchFocused = false }
                withAnimation(reduceMotion ? nil : .spring(response: 0.24, dampingFraction: 0.88)) {
                    showProfileMenu.toggle()
                }
            } label: {
                OwnerAvatarView(
                    name: store.userAvatarFallbackName,
                    signedIn: store.hasOwnerIdentity,
                    size: 34,
                    avatarPath: store.userProfile?.normalizedAvatarPath
                )
                    .overlay { Circle().strokeBorder(SummonTheme.bubbleStroke, lineWidth: 1) }
                    .overlay(alignment: .bottomTrailing) {
                        Circle().fill(store.isConnected ? SummonTheme.ok : .gray)
                            .frame(width: 9, height: 9)
                            .overlay { Circle().strokeBorder(SummonTheme.background, lineWidth: 1.8) }
                            .offset(x: 1, y: 1)
                    }
                    .overlay(alignment: .topTrailing) {
                        if updater.hasUpdate {
                            Circle().fill(SummonTheme.ok)
                                .frame(width: 9, height: 9)
                                .overlay { Circle().strokeBorder(SummonTheme.background, lineWidth: 1.8) }
                                .offset(x: 1, y: -1)
                        }
                    }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(store.userDisplayName)，菜单，\(store.isConnected ? "已连接" : "正在连接")")
        }
        if let latest = updater.latest {
            ToolbarItem(placement: .topBarLeading) {
                Button {
                    updater.openTestFlight()
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.down.circle.fill")
                            .font(.system(size: 13, weight: .semibold))
                        Text("更新 v\(latest.version)")
                            .font(.system(size: 12.5, weight: .semibold))
                            .lineLimit(1)
                            .fixedSize()
                    }
                    .foregroundStyle(SummonTheme.onOk)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(SummonTheme.ok, in: Capsule())
                }
                .buttonStyle(SummonPressStyle(compact: true))
                .accessibilityLabel("发现新版本 v\(latest.version)，前往 TestFlight 更新")
            }
        }
        ToolbarItem(placement: .topBarTrailing) {
            Button { path.append(.newGroup) } label: {
                Image(systemName: "plus").summonFont(.title2)
            }
            .accessibilityLabel("新建群聊")
            .disabled(!store.protocolReady)
        }
    }

    @ViewBuilder
    private func profileSheet(_ sheet: HomeSheet) -> some View {
        switch sheet {
        case .panel:
            NavigationStack {
                WorkspacePanelView(embedded: true) { roomID in
                    activeSheet = nil
                    openRoom(roomID)
                }
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
            .presentationCornerRadius(28)
        case .settings:
            NavigationStack {
                ConnectionSettingsView(embedded: true)
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
            .presentationCornerRadius(28)
        case .quota(let tankID):
            let allTanks = modelQuotaTanks(from: store.modelSummary)
            let selectedTank = allTanks.first(where: { $0["id"].stringValue == tankID })
                ?? allTanks.first
                ?? store.modelSummary[tankID]
            NavigationStack {
                ModelQuotaDetailsView(item: selectedTank, allTanks: allTanks, embedded: true)
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
            .presentationCornerRadius(28)
        case .archived:
            archivedRoomsSheet
        case .roomDetails(let id):
            NavigationStack {
                RoomDetailsView(roomID: id)
            }
        }
    }

    @ViewBuilder
    private var archivedRoomsSheet: some View {
        let q = assistantQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        let displayed = q.isEmpty ? assistantRooms : assistantRooms.filter { $0.name.localizedCaseInsensitiveContains(q) }
        NavigationStack {
            List {
                ForEach(displayed) { room in
                    let tag = room.isArchived ? "已停用" : (room.isFocus ? "轻量" : (room.resolvedShelfPolicy == "quiet_background" ? "静默" : "已收纳"))
                    HStack(spacing: 12) {
                        Button {
                            activeSheet = nil
                            path.append(.room(room.id))
                        } label: {
                            HStack(spacing: 12) {
                                RoomAvatar(room: room, size: 40, showOutline: false)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(room.name).summonFont(.body, weight: .medium).foregroundStyle(.primary).lineLimit(1)
                                    Text("\(tag) · \(room.members.count) 位成员").summonFont(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        Button(room.isArchived ? "移出停用" : "拉回") {
                            Task {
                                if room.isArchived { try? await store.restoreRoom(room) }
                                else { try? await store.unshelveRoom(room) }
                            }
                        }
                        .summonFont(.caption, weight: .medium)
                        .buttonStyle(.bordered)
                    }
                }
            }
            .searchable(text: $assistantQuery, prompt: "搜索群助手内的会话")
            .navigationTitle("群助手")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { activeSheet = nil }
                }
            }
        }
    }

    private var bottomSearchBar: some View {
        GlassEffectContainer(spacing: 12) {
            HStack(spacing: 12) {
                Button { openProfileSheet(.settings) } label: {
                    Image(systemName: "gearshape")
                        .font(.system(size: 19, weight: .medium))
                        .foregroundStyle(.primary)
                        .frame(width: 48, height: 48)
                        .glassEffect(.regular, in: Circle())
                }
                .buttonStyle(SummonPressStyle(compact: true))
                .accessibilityLabel("设置")

                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 17, weight: .medium))
                        .foregroundStyle(.secondary)
                    TextField("搜索群聊", text: $query)
                        .focused($searchFocused)
                        .submitLabel(.search)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    if !query.isEmpty {
                        Button { query = "" } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 16))
                                .foregroundStyle(.tertiary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("清除搜索")
                    }
                }
                .padding(.horizontal, 16)
                .frame(height: 48)
                .glassEffect(.regular, in: Capsule())
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 18)
        .padding(.bottom, 10)
        .background(alignment: .bottom) {
            LinearGradient(
                stops: [
                    .init(color: SummonTheme.background.opacity(0.0), location: 0.0),
                    .init(color: SummonTheme.background.opacity(0.66), location: 0.30),
                    .init(color: SummonTheme.background.opacity(0.92), location: 0.62),
                    .init(color: SummonTheme.background.opacity(0.98), location: 1.0)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea(edges: .bottom)
            .allowsHitTesting(false)
        }
    }

    private var pinnedGrid: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 16), count: 3), spacing: 20) {
            ForEach(pinnedEntries) { entry in
                Button { openEntry(entry) } label: {
                    VStack(spacing: 9) {
                        entryAvatar(entry, size: 74)
                        Text(entry.title)
                            .summonFont(.footnote, weight: .medium)
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 4)
                }
                .buttonStyle(SummonPressStyle(compact: true))
                .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 16))
                .contextMenu {
                    entryContextMenu(entry)
                } preview: {
                    entryPreviewCard(entry)
                }
            }
        }
    }

    @ViewBuilder
    private func folderHeaderRow(id: String, title: String, customFolder: HomeFolder?) -> some View {
        let collapsed = org.isCollapsed(id)
        let headerButton = Button {
            withAnimation(reduceMotion ? nil : .spring(response: 0.3, dampingFraction: 0.84)) {
                org.toggleCollapsed(id)
            }
        } label: {
            HStack(spacing: 5) {
                Text(title)
                    .summonFont(.subheadline, weight: .medium)
                    .foregroundStyle(.secondary)
                Image(systemName: "chevron.down")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.tertiary)
                    .rotationEffect(.degrees(collapsed ? -90 : 0))
                Spacer()
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)

        Group {
            if let customFolder {
                headerButton.contextMenu {
                    Button("重命名分组", systemImage: "pencil") {
                        renameFolderText = customFolder.name
                        renamingFolder = customFolder
                    }
                    Button("删除分组", systemImage: "trash", role: .destructive) {
                        org.deleteFolder(id: customFolder.id)
                    }
                }
            } else {
                headerButton
            }
        }
        .listRowInsets(EdgeInsets(top: 20, leading: 22, bottom: 8, trailing: 22))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
    }

    private func toggleEntryPin(_ entry: HomeEntry) {
        if entry.isSystem || entry.isFocus || entry.isArchived {
            withAnimation(reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.82)) {
                org.togglePin(entry.key)
            }
            return
        }
        let nextPolicy = entry.room.isPinnedByPolicy ? "auto" : "pinned"
        withAnimation(reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.82)) {
            if nextPolicy == "pinned" {
                if !org.isPinned(entry.key) { org.togglePin(entry.key) }
            } else {
                if org.isPinned(entry.key) { org.togglePin(entry.key) }
            }
        }
        Task { try? await store.setRoomShelfPolicy(entry.room, policy: nextPolicy) }
    }

    private func conversationRowCell(_ entry: HomeEntry) -> some View {
        let pinned = entry.isSystem ? org.isPinned(entry.key) : entry.room.isPinnedByPolicy
        return Button { openEntry(entry) } label: {
            entryRowLabel(entry)
        }
        .buttonStyle(.plain)
        .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 14))
        .contextMenu {
            entryContextMenu(entry)
        } preview: {
            entryPreviewCard(entry)
        }
        .listRowInsets(EdgeInsets(top: 15, leading: 20, bottom: 15, trailing: 20))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button(role: .destructive) {
                withAnimation(reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.84)) {
                    org.setHidden(entry.key, hidden: true)
                }
            } label: {
                Label("隐藏", systemImage: "eye.slash.fill")
            }
            .tint(.red)

            Button {
                toggleEntryPin(entry)
            } label: {
                Label(pinned ? "取消置顶" : "置顶", systemImage: pinned ? "pin.slash.fill" : "pin.fill")
            }
            .tint(Color(uiColor: .systemGray2))
        }
    }

    private func entryPreviewCard(_ entry: HomeEntry) -> some View {
        let botsSnapshot = store.bots
        let scheme = (SummonAppearance(rawValue: appearanceRaw) ?? .system).colorScheme
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                entryAvatar(entry, size: 28, bots: botsSnapshot, background: SummonTheme.surfaceElevated)
                Text(entry.title)
                    .summonFont(.headline)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Spacer()
                if !entry.timestamp.isEmpty {
                    Text(entry.timestamp)
                        .summonFont(.caption2)
                        .foregroundStyle(.tertiary)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)

            Rectangle()
                .fill(SummonTheme.hairline)
                .frame(height: 0.6)

            VStack(alignment: .leading, spacing: 10) {
                Text(entry.fullPreview)
                    .summonFont(.body)
                    .foregroundStyle(.primary)
                    .lineLimit(8)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(SummonTheme.botBubble, in: RoundedRectangle(cornerRadius: 16))
            }
            .padding(14)
        }
        .frame(width: 320, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
        .background(SummonTheme.surfaceElevated)
        .preferredColorScheme(scheme)
        .environment(store)
    }

    @ViewBuilder
    private func entryContextMenu(_ entry: HomeEntry) -> some View {
        if entry.isHub {
            Button("提醒与偏好", systemImage: "info.circle") {
                activeSheet = .roomDetails(entry.roomID)
            }
            Button("勿扰与主动设置", systemImage: "gearshape") {
                activeSheet = .settings
            }
        } else if entry.isFocus {
            Button("升级为正式群聊", systemImage: "sparkles") {
                Task { try? await store.promoteRoom(entry.room) }
            }
            if !entry.isShelved && !entry.isArchived {
                Button("收下并收纳进群助手", systemImage: "archivebox") {
                    Task { try? await store.shelveRoom(entry.room) }
                }
            }
            Button("主题详情", systemImage: "info.circle") {
                activeSheet = .roomDetails(entry.roomID)
            }
            if entry.room.archivable == true && !entry.room.isArchived {
                Divider()
                Button("停用并封存", systemImage: "pause.circle") {
                    archiveTargetRoom = entry.room
                    showArchiveConfirm = true
                }
            }
        } else {
            let pinned = entry.isSystem ? org.isPinned(entry.key) : entry.room.isPinnedByPolicy
            Button(pinned ? "取消置顶" : "置顶", systemImage: pinned ? "pin.slash" : "pin") {
                toggleEntryPin(entry)
            }
            Menu("移动到", systemImage: "folder") {
                let currentFolderID = org.folderID(for: entry.key)
                Button {
                    org.move(entry.key, toFolder: nil)
                } label: {
                    Label(entry.isSystem ? "系统" : "群聊", systemImage: currentFolderID == nil ? "checkmark" : "folder")
                }
                ForEach(org.folders) { folder in
                    Button {
                        org.move(entry.key, toFolder: folder.id)
                    } label: {
                        Label(folder.name, systemImage: currentFolderID == folder.id ? "checkmark" : "folder")
                    }
                }
                Divider()
                Button("新建分组", systemImage: "folder.badge.plus") {
                    pendingMoveKey = entry.key
                    newFolderName = ""
                    newFolderAlert = true
                }
            }
            Button("群聊详情", systemImage: "info.circle") {
                activeSheet = .roomDetails(entry.roomID)
            }
            if entry.room.archivable == true && !entry.room.isArchived {
                Divider()
                if !pinned && !entry.isShelved {
                    Button("收纳进群助手", systemImage: "archivebox") {
                        Task { try? await store.shelveRoom(entry.room) }
                    }
                }
                Button("停用并封存", systemImage: "pause.circle") {
                    archiveTargetRoom = entry.room
                    showArchiveConfirm = true
                }
            }
            Divider()
            Button("隐藏", systemImage: "eye.slash", role: .destructive) {
                withAnimation(reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.84)) {
                    org.setHidden(entry.key, hidden: true)
                }
            }
        }
    }

    private func archiveConfirmMessage(for room: SummonRoom) -> String {
        let roomTaskCount = (room.tasks ?? []).filter { ["active", "waiting"].contains($0.status) }.count
        let storeTaskCount = store.tasksForRoom(room.id).filter { ["active", "waiting"].contains($0.status) }.count
        let activeTasks = max(roomTaskCount, storeTaskCount)
        if activeTasks > 0 {
            return "「\(room.name)」当前有 \(activeTasks) 个未结束任务，停用封存会立即中止在途执行并暂停 Bot 自动唤醒。历史记录将保留在群助手中。"
        }
        return "将「\(room.name)」停用封存并暂停 Bot 自动唤醒与 Webhook？历史记录与资料全部保留，随时可移出停用。"
    }

    private func openEntry(_ entry: HomeEntry) {
        if !entry.nodeID.isEmpty && entry.nodeID != store.activeNodeID {
            Task {
                await store.switchNode(entry.nodeID)
                openRoom(entry.room.id)
            }
        } else {
            openRoom(entry.room.id)
        }
    }

    private var profileMenu: some View {
        let allTanks = modelQuotaTanks(from: store.modelSummary)
        let slots = modelQuotaSidebarSlots(from: store.modelSummary)
        let shownIDs = Set(slots.map { $0.tank["id"].stringValue })
        let hiddenTanks = allTanks.filter { !shownIDs.contains($0["id"].stringValue) }
        let hiddenAlert = hiddenTanks.contains { $0["alert"].bool == true }
        let columns = slots.count <= 1
            ? [GridItem(.flexible())]
            : [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)]
        return VStack(spacing: 4) {
            if let latest = updater.latest {
                Button {
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.14)) {
                        showProfileMenu = false
                    }
                    updater.openTestFlight()
                } label: {
                    Label("TestFlight 更新 v\(latest.version)", systemImage: "arrow.down.circle.fill")
                        .summonFont(.body, weight: .medium)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, minHeight: 42, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(SummonPressStyle())
                .foregroundStyle(SummonTheme.ok)
                Divider().padding(.vertical, 4)
            }
            if !slots.isEmpty {
                ZStack(alignment: .topTrailing) {
                    LazyVGrid(columns: columns, spacing: 6) {
                        ForEach(Array(slots.enumerated()), id: \.offset) { _, slot in
                            let tankID = slot.tank["id"].stringValue.isEmpty ? "chat" : slot.tank["id"].stringValue
                            ModelQuotaCard(item: slot.tank, roleLabel: slot.roleLabel) {
                                openProfileSheet(.quota(tankID))
                            }
                        }
                    }
                    if !hiddenTanks.isEmpty {
                        let badgeColor: Color = hiddenAlert ? SummonTheme.warn : .secondary
                        Text("+\(hiddenTanks.count)")
                            .font(.system(size: 9.5, weight: .semibold).monospacedDigit())
                            .foregroundStyle(badgeColor)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(SummonTheme.surface, in: Capsule())
                            .overlay(Capsule().stroke(badgeColor.opacity(0.45), lineWidth: 0.8))
                            .offset(x: -2, y: -7)
                            .allowsHitTesting(false)
                    }
                }.padding(.vertical, 6)
            }
            Divider().padding(.vertical, 4)
            profileMenuButton("面板", symbol: "square.stack.3d.up") { openProfileSheet(.panel) }
            profileMenuButton("设置", symbol: "gearshape") { openProfileSheet(.settings) }
            if !hiddenEntries.isEmpty {
                Divider().padding(.vertical, 4)
                profileMenuButton("已隐藏群聊（\(hiddenEntries.count)）", symbol: "eye.slash") { openProfileRoute(.hidden) }
            }
        }
        .padding(12)
        .frame(width: 236)
    }

    private func profileMenuButton(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .summonFont(.body).frame(maxWidth: .infinity, minHeight: 42, alignment: .leading)
                .contentShape(Rectangle())
        }.buttonStyle(SummonPressStyle()).foregroundStyle(.primary)
    }

    private func openRoute(_ route: ConversationRoute) {
        if path.last != route { path.append(route) }
    }

    private func openProfileSheet(_ sheet: HomeSheet) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.14)) {
            showProfileMenu = false
        }
        activeSheet = sheet
    }

    private func openProfileRoute(_ route: ConversationRoute) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.14)) {
            showProfileMenu = false
        }
        openRoute(route)
    }

    private func openNotification() {
        guard let id = SummonPush.shared.destinationRoomID, !openingPush else { return }
        let targetNode = SummonPush.shared.destinationNodeID
        if let targetNode, !store.onlineNodes.contains(where: { $0.id == targetNode }) { return }
        guard store.protocolReady || (targetNode != nil && targetNode != store.activeNodeID) else { return }
        openingPush = true
        Task {
            defer {
                openingPush = false
                if SummonPush.shared.destinationRoomID != id || SummonPush.shared.destinationNodeID != targetNode { openNotification() }
            }
            do {
                guard try await store.openPushRoom(id, nodeID: targetNode),
                      SummonPush.shared.destinationRoomID == id, SummonPush.shared.destinationNodeID == targetNode else { return }
                showProfileMenu = false
                activeSheet = nil
                path = [.room(id)]
                SummonPush.shared.destinationRoomID = nil
                SummonPush.shared.destinationNodeID = nil
            } catch {
                guard SummonPush.shared.destinationRoomID == id, SummonPush.shared.destinationNodeID == targetNode else { return }
                store.errorMessage = error.localizedDescription
            }
        }
    }

    private func openRoom(_ id: String) { path.append(.room(id)) }
}
