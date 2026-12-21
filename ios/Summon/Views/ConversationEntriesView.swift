import SwiftUI

private let botMaintenanceRoomID = SummonRoom.botMaintenanceRoomID
private let summonHubRoomID = SummonRoom.summonHubRoomID

struct HomeEntry: Identifiable {
    let key: String
    let nodeID: String
    let nodeName: String
    let room: SummonRoom
    let title: String
    let preview: String
    let fullPreview: String
    let timestamp: String
    let sortDate: String
    let isHub: Bool
    let isSystem: Bool
    let isFocus: Bool
    let isShelved: Bool
    let isArchived: Bool
    let isWorking: Bool

    var id: String { key }
    var roomID: String { room.id }
}

extension ConversationListView {
    var allEntries: [HomeEntry] {
        let multiOnline = store.onlineNodes.count > 1
        let items = store.hubNodes.isEmpty
            ? store.rooms.filter(\.isGroup).map { ("", "", $0) }
            : store.mixedGroupRooms
        return items.map { (nodeID, nodeName, room) in
            let last = room.lastMessage
            let sameNode = nodeID.isEmpty || nodeID == store.activeNodeID
            let workingIDs = store.isConnected && sameNode ? store.workingBotIDsForRoom(room.id) : []
            let activeBot = store.bots.first { workingIDs.contains($0.id) }
            let singleLine: String
            let fullText: String
            if let activeBot {
                singleLine = "\(activeBot.name) · 正在处理…"
                let raw = SummonMarkdown.stripMarkdown(last?.content ?? "", singleLine: false)
                fullText = raw.isEmpty ? singleLine : raw
            } else if let last {
                let body = last.previewText
                if let card = last.card {
                    let source = card["source_room_name"].string ?? card["title"].string ?? (card["kind"].string == "reminder" ? "提醒" : card["kind"].string == "idea" ? "建议" : "动态")
                    singleLine = "\(source)：\(body)"
                } else {
                    let sender = store.name(for: last)
                    singleLine = "\(sender)：\(body)"
                }
                let raw = SummonMarkdown.stripMarkdown(last.content, singleLine: false)
                fullText = raw.isEmpty ? singleLine : raw
            } else {
                singleLine = room.isHub ? "随手问 · 通知与提醒" : "开始聊天"
                fullText = room.isHub ? "随手问点什么、搜动态，或说“几天后提醒我…”" : "还没有消息，点按开始对话。"
            }
            let date = last?.createdAt ?? room.updatedAt ?? room.createdAt ?? ""
            let entryKey = multiOnline && !nodeID.isEmpty ? "room:\(nodeID):\(room.id)" : "room:\(room.id)"
            return HomeEntry(
                key: entryKey,
                nodeID: nodeID,
                nodeName: multiOnline ? nodeName : "",
                room: room,
                title: room.name,
                preview: singleLine,
                fullPreview: fullText,
                timestamp: SummonFormat.time(last?.createdAt),
                sortDate: date,
                isHub: room.id == summonHubRoomID,
                isSystem: room.id == botMaintenanceRoomID,
                isFocus: room.isFocus,
                isShelved: room.isShelved,
                isArchived: room.isArchived,
                isWorking: activeBot != nil
            )
        }
        .sorted {
            if $0.sortDate != $1.sortDate { return $0.sortDate > $1.sortDate }
            return $0.title.localizedStandardCompare($1.title) == .orderedAscending
        }
    }

    func hubEntryLabel(
        _ hubEntry: HomeEntry,
        focusCount: Int = 0,
        anyFocusRunning: Bool = false,
        focusExpanded: Bool = true,
        onToggleFocus: (() -> Void)? = nil
    ) -> some View {
        HStack(spacing: 14) {
            entryAvatar(hubEntry, size: 50)
                .overlay(alignment: .bottomTrailing) {
                    if hubEntry.isWorking {
                        Circle()
                            .fill(Color.orange)
                            .frame(width: 11, height: 11)
                            .overlay { Circle().strokeBorder(SummonTheme.background, lineWidth: 2) }
                    }
                }
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .center, spacing: 8) {
                    Text(hubEntry.title)
                        .summonFont(.body, weight: .semibold)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Spacer(minLength: 8)
                    if focusCount > 0, let onToggleFocus {
                        Button(action: onToggleFocus) {
                            HStack(spacing: 4) {
                                if anyFocusRunning {
                                    Circle()
                                        .fill(Color.accentColor)
                                        .frame(width: 5, height: 5)
                                }
                                Text("\(focusCount)")
                                    .summonFont(.caption2, weight: .medium)
                                    .foregroundStyle(.secondary)
                                Text(focusExpanded ? "▾" : "▸")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(.tertiary)
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(SummonTheme.background.opacity(0.75), in: Capsule())
                            .overlay { Capsule().strokeBorder(SummonTheme.hairline, lineWidth: 0.6) }
                        }
                        .buttonStyle(.plain)
                    } else if !hubEntry.timestamp.isEmpty {
                        Text(hubEntry.timestamp)
                            .summonFont(.caption2)
                            .foregroundStyle(.tertiary)
                    }
                }
                Text(hubEntry.preview)
                    .summonFont(.footnote)
                    .foregroundStyle(hubEntry.isWorking ? Color.orange : Color.secondary)
                    .lineLimit(1)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(SummonTheme.hairline, lineWidth: 0.7)
        }
        .contentShape(Rectangle())
    }

    func entryRowLabel(_ entry: HomeEntry) -> some View {
        HStack(spacing: 15) {
            entryAvatar(entry, size: 52)
                .overlay(alignment: .bottomTrailing) {
                    if entry.isWorking {
                        Circle()
                            .fill(Color.orange)
                            .frame(width: 11, height: 11)
                            .overlay { Circle().strokeBorder(SummonTheme.background, lineWidth: 2) }
                    }
                }
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(entry.title)
                        .summonFont(.body, weight: .semibold)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if !entry.nodeName.isEmpty {
                        Text(entry.nodeName)
                            .font(.caption2.weight(.medium))
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(SummonTheme.surface, in: Capsule())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    if let pending = entry.room.pending_prompt, !entry.room.isArchived {
                        Text(pending.isStrongConfirm ? "待确认" : "等你回复")
                            .font(.caption2.weight(.bold))
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(
                                pending.isStrongConfirm ? Color.orange : Color.orange.opacity(0.22),
                                in: Capsule()
                            )
                            .foregroundStyle(pending.isStrongConfirm ? Color.white : Color.orange)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 8)
                    if !entry.timestamp.isEmpty {
                        Text(entry.timestamp)
                            .summonFont(.caption)
                            .foregroundStyle(.tertiary)
                    }
                }
                Text(entry.preview)
                    .summonFont(.subheadline)
                    .foregroundStyle(entry.isWorking ? Color.orange : Color.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        }
        .contentShape(Rectangle())
    }

    @ViewBuilder
    func entryAvatar(_ entry: HomeEntry, size: CGFloat, bots: [SummonBot]? = nil, background: Color = SummonTheme.background) -> some View {
        let sameNode = entry.nodeID.isEmpty || entry.nodeID == store.activeNodeID
        let workingIDs: Set<String> = (sameNode && store.isConnected && !entry.room.isArchived)
            ? store.workingBotIDsForRoom(entry.room.id)
            : []
        RoomAvatar(
            room: entry.room,
            size: size,
            background: background,
            bots: bots,
            workingBotIDs: workingIDs,
            animated: sameNode && !entry.room.isArchived
        )
    }

    var connectionStatus: some View {
        VStack(spacing: 8) {
            if store.isLoading && store.bots.isEmpty {
                ProgressView("正在打开工作空间…").padding(.top, 18)
            }
            if let notice = store.protocolNotice {
                SummonProtocolNotice(notice: notice, needsUpdate: store.needsClientUpdate)
            }
            if let error = store.errorMessage {
                HStack(alignment: .top) {
                    InlineError(message: error)
                    Button("重连") { Task { await store.refresh() } }.buttonStyle(.glass)
                }
            } else if !store.isConnected && !store.bots.isEmpty {
                Label("已显示本机记录，正在连接…", systemImage: "wifi.slash")
                    .summonFont(.footnote).foregroundStyle(.secondary)
            }
        }
    }
}

struct HiddenConversationsView: View {
    let entries: [HomeEntry]
    let onRestore: (String) -> Void

    var body: some View {
        List {
            if entries.isEmpty {
                Text("没有已隐藏的群聊")
                    .foregroundStyle(.secondary)
            }
            ForEach(entries) { entry in
                HStack(spacing: 12) {
                    RoomAvatar(room: entry.room, size: 38)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(entry.title).summonFont(.body, weight: .medium)
                        Text(entry.preview).summonFont(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    Spacer()
                    Button("取消隐藏") { onRestore(entry.key) }
                        .buttonStyle(.bordered)
                }
            }
        }
        .navigationTitle("已隐藏群聊")
        .navigationBarTitleDisplayMode(.inline)
    }
}
